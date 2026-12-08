-- =============================================================================
-- RURALINK — 08 : Data marts (carte, dashboard, priorisation)
-- Règle : ce qui vient du DWH (lent à changer) => VUE MATÉRIALISÉE + index unique
--         (REFRESH CONCURRENTLY) ; ce qui vient de l'app (temps réel) => VUE.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- MV 1 : profil de chaque douar (géo + population + isolement + dernier risque)
-- -----------------------------------------------------------------------------
DROP MATERIALIZED VIEW IF EXISTS mart.mv_douar_profil CASCADE;
CREATE MATERIALIZED VIEW mart.mv_douar_profil AS
WITH acc AS (
  SELECT DISTINCT ON (dd.code_douar) dd.code_douar, f.*, dt.date_jour AS date_mesure
  FROM dwh.fait_accessibilite_douar f
  JOIN dwh.dim_douar dd USING (douar_sk)
  JOIN dwh.dim_date dt ON dt.date_key = f.date_mesure_key
  ORDER BY dd.code_douar, f.date_mesure_key DESC
), pop AS (
  SELECT DISTINCT ON (dd.code_douar) dd.code_douar, p.population, p.menages, p.millesime
  FROM dwh.fait_population_douar p JOIN dwh.dim_douar dd USING (douar_sk)
  ORDER BY dd.code_douar, p.millesime DESC
), risque AS (     -- dernière prédiction du modèle actif (ou du plus récent si aucun actif)
  SELECT DISTINCT ON (dd.code_douar) dd.code_douar, f.prediction_sk, f.score_risque, f.predit_le,
         f.horizon_h, nr.code AS niveau_risque, nr.libelle AS niveau_libelle, nr.couleur_hex,
         ts.code AS type_risque, ts.libelle AS type_risque_libelle, f.facteurs,
         m.nom || ' ' || m.version AS modele
  FROM dwh.fait_prediction_risque f
  JOIN dwh.dim_douar dd USING (douar_sk)
  JOIN dwh.dim_modele_ml m USING (modele_sk)
  JOIN ref.niveau_risque nr ON nr.niveau_id = f.niveau_risque_sk
  LEFT JOIN ref.type_signalement ts ON ts.type_signalement_id = f.type_signalement_sk
  ORDER BY dd.code_douar, m.est_actif DESC, f.predit_le DESC
), ind AS (
  SELECT DISTINCT ON (commune_sk) commune_sk, ipm_pct, taux_pauvrete_pct, taux_vulnerabilite_pct, eau_courante_pct
  FROM dwh.fait_indicateurs_commune ORDER BY commune_sk, millesime DESC
)
SELECT d.code_douar, d.douar_sk, d.nom_ar, d.nom_fr, d.type_douar, d.fraction_ar,
       c.code_commune, c.nom_fr AS commune_fr, c.nom_ar AS commune_ar, d.cercle_ar,
       d.lat, d.lng, d.geom, d.geocodage_methode, d.geocodage_confiance, d.distance_chefchaouen_km,
       (d.distance_chefchaouen_km <= meta.param_num('perimetre_cible_km')) AS dans_perimetre_cible,
       pop.population, pop.menages,
       acc.date_mesure, acc.source_mesure,
       acc.dist_route_goudronnee_km, acc.dist_route_carrossable_km, acc.dist_ecole_primaire_km,
       acc.dist_college_km, acc.dist_lycee_km, acc.dist_college_lycee_km, acc.dist_centre_sante_km,
       acc.dist_marche_km, acc.tps_centre_sante_min,
       acc.idx_route, acc.idx_ecole, acc.idx_college_lycee, acc.idx_sante, acc.idx_marche,
       acc.indice_isolement, acc.classe_isolement, acc.est_impute,
       ie.nom AS ecole_proche, isa.nom AS sante_proche, im.nom AS marche_proche,
       r.prediction_sk, r.score_risque, coalesce(r.niveau_risque, 'inconnu') AS niveau_risque,
       r.niveau_libelle, coalesce(r.couleur_hex, '#9E9E9E') AS couleur_hex,
       r.type_risque, r.type_risque_libelle, r.facteurs AS facteurs_risque, r.predit_le, r.modele,
       ind.ipm_pct, ind.taux_pauvrete_pct, ind.taux_vulnerabilite_pct, ind.eau_courante_pct
FROM dwh.dim_douar d
JOIN dwh.dim_commune c USING (commune_sk)
LEFT JOIN pop    ON pop.code_douar = d.code_douar
LEFT JOIN acc    ON acc.code_douar = d.code_douar
LEFT JOIN risque r ON r.code_douar = d.code_douar
LEFT JOIN ind    ON ind.commune_sk = d.commune_sk
LEFT JOIN dwh.dim_infrastructure ie  ON ie.infra_sk  = acc.infra_ecole_sk
LEFT JOIN dwh.dim_infrastructure isa ON isa.infra_sk = acc.infra_sante_sk
LEFT JOIN dwh.dim_infrastructure im  ON im.infra_sk  = acc.infra_marche_sk
WHERE d.est_courant
WITH NO DATA;

CREATE UNIQUE INDEX ux_mv_douar_profil ON mart.mv_douar_profil (code_douar);   -- requis pour CONCURRENTLY
CREATE INDEX ix_mv_douar_profil_geom    ON mart.mv_douar_profil USING gist (geom);
CREATE INDEX ix_mv_douar_profil_commune ON mart.mv_douar_profil (code_commune);
CREATE INDEX ix_mv_douar_profil_nom     ON mart.mv_douar_profil USING gin (staging.norm_ar(nom_ar) gin_trgm_ops);

-- -----------------------------------------------------------------------------
-- MV 2 : KPI par commune
-- -----------------------------------------------------------------------------
DROP MATERIALIZED VIEW IF EXISTS mart.mv_kpi_commune CASCADE;
CREATE MATERIALIZED VIEW mart.mv_kpi_commune AS
SELECT p.code_commune, p.commune_fr, p.commune_ar,
       count(*)                                    AS nb_douars,
       sum(p.population)                           AS population,
       round(avg(p.indice_isolement), 1)           AS indice_isolement_moyen,
       count(*) FILTER (WHERE p.classe_isolement IN ('fort','tres_fort')) AS nb_douars_tres_isoles,
       round(avg(p.score_risque), 3)               AS score_risque_moyen,
       count(*) FILTER (WHERE p.niveau_risque IN ('eleve','critique')) AS nb_douars_risque_eleve,
       round(avg(p.dist_centre_sante_km), 1)       AS dist_moy_sante_km,
       round(avg(p.dist_college_lycee_km), 1)      AS dist_moy_college_lycee_km,
       max(p.ipm_pct)                              AS ipm_pct,
       max(p.taux_pauvrete_pct)                    AS taux_pauvrete_pct,
       (SELECT count(*) FROM dwh.fait_intervention fi JOIN dwh.dim_douar dd USING (douar_sk)
         WHERE dd.code_commune = p.code_commune AND fi.statut = 'realisee') AS nb_interventions_realisees,
       (SELECT coalesce(sum(fi.nb_beneficiaires),0) FROM dwh.fait_intervention fi JOIN dwh.dim_douar dd USING (douar_sk)
         WHERE dd.code_commune = p.code_commune AND fi.statut = 'realisee') AS nb_beneficiaires_touches,
       ST_SetSRID(ST_MakePoint(avg(p.lng), avg(p.lat)), 4326)::geography AS geom
FROM mart.mv_douar_profil p
GROUP BY p.code_commune, p.commune_fr, p.commune_ar
WITH NO DATA;
CREATE UNIQUE INDEX ux_mv_kpi_commune ON mart.mv_kpi_commune (code_commune);

-- -----------------------------------------------------------------------------
-- MV 3 : couches de points pour la carte (services, ouvrages, sites naturels)
-- -----------------------------------------------------------------------------
DROP MATERIALIZED VIEW IF EXISTS mart.mv_couche_points CASCADE;
CREATE MATERIALIZED VIEW mart.mv_couche_points AS
SELECT 'infra:' || i.infra_sk AS id_point, 'infrastructure' AS couche, i.famille AS groupe, i.categorie,
       i.nom, i.statut, i.lat, i.lng, i.attributs, i.doublon_possible
FROM dwh.dim_infrastructure i WHERE i.est_courant AND i.lat IS NOT NULL
UNION ALL
SELECT 'geo:' || g.geo_sk, 'geographie', 'naturel', g.categorie, g.nom, NULL, g.lat, g.lng,
       g.attributs || jsonb_strip_nulls(jsonb_build_object('altitude_m', g.altitude_m, 'surface_ha', g.surface_ha)), false
FROM dwh.dim_geographie g WHERE g.lat IS NOT NULL
UNION ALL
SELECT 'station:' || s.station_sk, 'meteo', 'station', s.type_station, s.nom, NULL, s.lat, s.lng, '{}'::jsonb, false
FROM dwh.dim_station_meteo s WHERE s.lat IS NOT NULL
WITH NO DATA;
CREATE UNIQUE INDEX ux_mv_couche_points ON mart.mv_couche_points (id_point);

-- -----------------------------------------------------------------------------
-- MV 4 : tableau de bord mensuel des interventions (historique DWH)
-- -----------------------------------------------------------------------------
DROP MATERIALIZED VIEW IF EXISTS mart.mv_interventions_mensuel CASCADE;
CREATE MATERIALIZED VIEW mart.mv_interventions_mensuel AS
SELECT dt.annee, dt.mois, dd.code_commune, ti.code AS type_intervention, fi.statut,
       count(*) AS nb_interventions,
       coalesce(sum(fi.nb_beneficiaires), 0) AS nb_beneficiaires,
       coalesce(sum(fi.quantite_livree), 0)  AS quantite_livree,
       coalesce(sum(fi.cout_estime_mad), 0)  AS cout_estime_mad,
       round(avg(fi.duree_h), 1)              AS duree_moy_h,
       round(avg(fi.delai_depuis_demande_h), 1) AS delai_moy_depuis_demande_h
FROM dwh.fait_intervention fi
JOIN dwh.dim_douar dd USING (douar_sk)
JOIN ref.type_intervention ti ON ti.type_intervention_id = fi.type_intervention_sk
JOIN dwh.dim_date dt ON dt.date_key = coalesce(fi.date_fin_key, fi.date_debut_key, fi.date_planifiee_key, fi.date_creation_key)
GROUP BY 1,2,3,4,5
WITH NO DATA;
CREATE UNIQUE INDEX ux_mv_int_mensuel ON mart.mv_interventions_mensuel (annee, mois, code_commune, type_intervention, statut);

-- -----------------------------------------------------------------------------
-- VUE temps réel : situation de chaque douar = profil (MV) + activité app (live)
--   score_priorite (0..1) =
--       0.40 × score de risque ML
--     + 0.25 × indice d'isolement / 100
--     + 0.15 × poids démographique (log population normalisé)
--     + 0.10 × pauvreté (IPM communal normalisé)
--     + 0.10 × besoins ouverts non couverts (demandes ouvertes urgentes)
--     − 0.10 si une intervention est déjà en cours / planifiée
-- -----------------------------------------------------------------------------
CREATE OR REPLACE VIEW mart.v_douar_situation AS
WITH act AS (
  SELECT code_douar,
         count(*) FILTER (WHERE src = 's' AND statut IN ('ouvert','confirme','en_traitement')) AS nb_signalements_ouverts,
         count(*) FILTER (WHERE src = 'd' AND statut IN ('ouverte','en_relation','en_cours'))  AS nb_demandes_ouvertes,
         max(urgence) FILTER (WHERE src = 'd' AND statut IN ('ouverte','en_relation','en_cours')) AS urgence_max,
         count(*) FILTER (WHERE src = 'i' AND statut IN ('planifiee','en_cours')) AS nb_interventions_actives,
         count(*) FILTER (WHERE src = 'i' AND statut = 'realisee' AND ts > now() - interval '90 days') AS nb_interventions_90j,
         max(ts) FILTER (WHERE src = 'i' AND statut = 'realisee') AS derniere_intervention_le
  FROM (
    SELECT 's' src, code_douar, statut, NULL::smallint urgence, cree_le ts FROM app.signalement
    UNION ALL SELECT 'd', code_douar, statut, urgence, cree_le FROM app.demande_aide
    UNION ALL SELECT 'i', code_douar, statut, NULL, coalesce(fin_reelle, date_planifiee, cree_le) FROM app.intervention
  ) x GROUP BY code_douar
), bornes AS (
  SELECT ln(greatest(max(population),2)) AS lmax, max(ipm_pct) AS ipm_max FROM mart.mv_douar_profil
)
SELECT p.*,
       coalesce(a.nb_signalements_ouverts, 0) AS nb_signalements_ouverts,
       coalesce(a.nb_demandes_ouvertes, 0)    AS nb_demandes_ouvertes,
       a.urgence_max,
       coalesce(a.nb_interventions_actives, 0) AS nb_interventions_actives,
       coalesce(a.nb_interventions_90j, 0)    AS nb_interventions_90j,
       a.derniere_intervention_le,
       round(greatest(0, least(1,
           0.40 * coalesce(p.score_risque, 0)
         + 0.25 * coalesce(p.indice_isolement, 0) / 100
         + 0.15 * coalesce(ln(greatest(p.population, 1)) / nullif(b.lmax, 0), 0)
         + 0.10 * coalesce(p.ipm_pct / nullif(b.ipm_max, 0), 0)
         + 0.10 * least(coalesce(a.urgence_max, 0) / 5.0, 1)
         - CASE WHEN coalesce(a.nb_interventions_actives, 0) > 0 THEN 0.10 ELSE 0 END
       ))::numeric, 4) AS score_priorite
FROM mart.mv_douar_profil p
CROSS JOIN bornes b
LEFT JOIN act a ON a.code_douar = p.code_douar;

CREATE OR REPLACE VIEW mart.v_douars_prioritaires AS
SELECT rank() OVER (ORDER BY score_priorite DESC, score_risque DESC NULLS LAST) AS rang_priorite, *
FROM mart.v_douar_situation;

-- -----------------------------------------------------------------------------
-- VUE temps réel : suivi des interventions (sans données personnelles)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE VIEW mart.v_interventions_suivi AS
SELECT i.intervention_id, i.titre, i.statut, st.libelle AS statut_libelle,
       ti.code AS type_intervention, ti.libelle AS type_intervention_libelle,
       i.code_douar, p.nom_ar AS douar_nom_ar, p.nom_fr AS douar_nom_fr, p.commune_fr,
       coalesce(i.lat, p.lat) AS lat, coalesce(i.lng, p.lng) AS lng,
       i.date_planifiee, i.debut_reel, i.fin_reelle, i.nb_beneficiaires, i.quantite_livree, i.unite,
       a.nom_affiche AS responsable, a.type_acteur AS responsable_type,
       (SELECT count(*) FROM app.intervention_participant x WHERE x.intervention_id = i.intervention_id) AS nb_participants,
       (SELECT count(*) FROM app.intervention_preuve x WHERE x.intervention_id = i.intervention_id) AS nb_preuves,
       i.demande_id, i.signalement_id, s.type_signalement_code, s.niveau_risque_code,
       i.cree_le, i.maj_le
FROM app.intervention i
JOIN ref.type_intervention ti ON ti.code = i.type_intervention_code
JOIN ref.statut st ON st.entite = 'intervention' AND st.code = i.statut
LEFT JOIN mart.mv_douar_profil p ON p.code_douar = i.code_douar
LEFT JOIN app.acteur a ON a.acteur_id = i.responsable_id
LEFT JOIN app.signalement s ON s.signalement_id = i.signalement_id;

-- Couverture des besoins : demandes ouvertes sans aidant accepté
CREATE OR REPLACE VIEW mart.v_besoins_non_couverts AS
SELECT d.demande_id, d.code_douar, p.nom_ar, p.commune_fr, d.type_intervention_code, d.urgence,
       d.nb_personnes, d.statut, d.cree_le, round(dwh.fn_heures(d.cree_le, now()), 1) AS attente_h,
       coalesce(p.lat, d.lat) AS lat, coalesce(p.lng, d.lng) AS lng
FROM app.demande_aide d
LEFT JOIN mart.mv_douar_profil p ON p.code_douar = d.code_douar
WHERE d.statut IN ('ouverte','en_relation')
  AND NOT EXISTS (SELECT 1 FROM app.mise_en_relation m WHERE m.demande_id = d.demande_id AND m.statut = 'acceptee');
