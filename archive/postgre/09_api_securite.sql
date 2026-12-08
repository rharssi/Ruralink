-- =============================================================================
-- RURALINK — 09 : API SQL (backend + chatbot Gemini), mise en relation, droits
--
-- Le chatbot n'a AUCUN droit sur les tables : il ne peut qu'exécuter les
-- fonctions api.chat_* (SECURITY DEFINER, paramètres typés, limites bornées,
-- résultats agrégés / sans PII). Pas de SQL généré par le LLM.
-- =============================================================================

-- Résolution tolérante d'une commune (nom fr, nom ar ou code 'CC.MM')
CREATE OR REPLACE FUNCTION api.fn_resoudre_commune(p text) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT code_commune FROM dwh.dim_commune
  WHERE p IS NOT NULL AND (code_commune = p OR staging.norm_lat(nom_fr) = staging.norm_lat(p)
         OR staging.norm_ar(nom_ar) = staging.norm_ar(p)
         OR similarity(staging.norm_lat(nom_fr), staging.norm_lat(p)) > 0.5)
  ORDER BY (code_commune = p) DESC, similarity(coalesce(staging.norm_lat(nom_fr),''), coalesce(staging.norm_lat(p),'')) DESC
  LIMIT 1
$$;

-- -----------------------------------------------------------------------------
-- OUTILS CHATBOT (function calling Gemini)
-- -----------------------------------------------------------------------------

-- 1. Rechercher un douar par nom (arabe ou latin, tolérant aux fautes) ou code
CREATE OR REPLACE FUNCTION api.chat_rechercher_douar(p_texte text, p_commune text DEFAULT NULL, p_limite int DEFAULT 5)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp SET statement_timeout = '3s' AS $$
  WITH q AS (SELECT staging.norm_ar(p_texte) AS qa, lower(unaccent(coalesce(p_texte,''))) AS ql,
                    api.fn_resoudre_commune(p_commune) AS cc)
  SELECT coalesce(jsonb_agg(r ORDER BY (r->>'pertinence')::numeric DESC), '[]'::jsonb) FROM (
    SELECT jsonb_build_object('code_douar', p.code_douar, 'nom_ar', p.nom_ar, 'nom_fr', p.nom_fr,
             'commune', p.commune_fr, 'population', p.population, 'niveau_risque', p.niveau_risque,
             'indice_isolement', p.indice_isolement,
             'pertinence', round(greatest(similarity(staging.norm_ar(p.nom_ar), q.qa),
                                          similarity(lower(unaccent(coalesce(p.nom_fr,''))), q.ql),
                                          CASE WHEN p.code_douar = p_texte THEN 1 ELSE 0 END)::numeric, 2)) AS r
    FROM mart.mv_douar_profil p, q
    WHERE (q.cc IS NULL OR p.code_commune = q.cc)
      AND (p.code_douar = p_texte OR staging.norm_ar(p.nom_ar) % q.qa
           OR lower(unaccent(coalesce(p.nom_fr,''))) % q.ql
           OR staging.norm_ar(p.nom_ar) LIKE '%' || q.qa || '%')
    ORDER BY greatest(similarity(staging.norm_ar(p.nom_ar), q.qa), similarity(lower(unaccent(coalesce(p.nom_fr,''))), q.ql)) DESC
    LIMIT least(greatest(coalesce(p_limite, 5), 1), 10)
  ) s
$$;

-- 2. Fiche complète d'un douar (accessibilité, risque, activité) — sans PII
CREATE OR REPLACE FUNCTION api.chat_profil_douar(p_code_douar text)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp SET statement_timeout = '3s' AS $$
  SELECT jsonb_strip_nulls(jsonb_build_object(
    'code_douar', s.code_douar, 'nom_ar', s.nom_ar, 'nom_fr', s.nom_fr, 'type', s.type_douar,
    'commune', s.commune_fr, 'commune_ar', s.commune_ar,
    'position', jsonb_build_object('lat', s.lat, 'lng', s.lng, 'precision', s.geocodage_methode,
                                   'confiance', s.geocodage_confiance),
    'distance_chefchaouen_km', s.distance_chefchaouen_km, 'dans_perimetre_cible', s.dans_perimetre_cible,
    'population', s.population, 'menages', s.menages,
    'distances_km', jsonb_build_object('route_goudronnee', s.dist_route_goudronnee_km,
        'ecole_primaire', s.dist_ecole_primaire_km, 'college_ou_lycee', s.dist_college_lycee_km,
        'centre_sante', s.dist_centre_sante_km, 'marche_estime', s.dist_marche_km,
        'source', s.source_mesure, 'valeurs_imputees', s.est_impute),
    'isolement', jsonb_build_object('indice', s.indice_isolement, 'classe', s.classe_isolement,
        'route', s.idx_route, 'ecole', s.idx_ecole, 'college_lycee', s.idx_college_lycee,
        'sante', s.idx_sante, 'marche', s.idx_marche),
    'risque', jsonb_build_object('score', s.score_risque, 'niveau', s.niveau_risque, 'type', s.type_risque_libelle,
        'facteurs', s.facteurs_risque, 'calcule_le', s.predit_le, 'modele', s.modele),
    'pauvrete_commune', jsonb_build_object('ipm_pct', s.ipm_pct, 'taux_pauvrete_pct', s.taux_pauvrete_pct),
    'activite', jsonb_build_object('signalements_ouverts', s.nb_signalements_ouverts,
        'demandes_ouvertes', s.nb_demandes_ouvertes, 'interventions_actives', s.nb_interventions_actives,
        'interventions_90j', s.nb_interventions_90j, 'derniere_intervention', s.derniere_intervention_le),
    'score_priorite', s.score_priorite,
    'services_proches', jsonb_build_object('ecole', s.ecole_proche, 'sante', s.sante_proche, 'marche', s.marche_proche)))
  FROM mart.v_douar_situation s WHERE s.code_douar = p_code_douar
$$;

-- 3. Douars prioritaires (filtre commune / niveau de risque minimal)
CREATE OR REPLACE FUNCTION api.chat_douars_prioritaires(p_commune text DEFAULT NULL, p_niveau_min text DEFAULT NULL,
                                                        p_perimetre_cible boolean DEFAULT NULL, p_limite int DEFAULT 10)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp SET statement_timeout = '3s' AS $$
  SELECT coalesce(jsonb_agg(jsonb_build_object('rang', t.rg, 'code_douar', t.code_douar, 'nom_ar', t.nom_ar,
           'nom_fr', t.nom_fr, 'commune', t.commune_fr, 'population', t.population,
           'score_priorite', t.score_priorite, 'niveau_risque', t.niveau_risque,
           'indice_isolement', t.indice_isolement, 'demandes_ouvertes', t.nb_demandes_ouvertes,
           'interventions_actives', t.nb_interventions_actives, 'lat', t.lat, 'lng', t.lng) ORDER BY t.rg), '[]')
  FROM (
    SELECT row_number() OVER (ORDER BY s.score_priorite DESC) AS rg, s.*
    FROM mart.v_douar_situation s
    LEFT JOIN ref.niveau_risque nr ON nr.code = s.niveau_risque
    WHERE (p_commune IS NULL OR s.code_commune = api.fn_resoudre_commune(p_commune))
      AND (p_niveau_min IS NULL OR nr.niveau_id >= (SELECT niveau_id FROM ref.niveau_risque WHERE code = p_niveau_min))
      AND (p_perimetre_cible IS NULL OR s.dans_perimetre_cible = p_perimetre_cible)
    ORDER BY s.score_priorite DESC
    LIMIT least(greatest(coalesce(p_limite, 10), 1), 25)
  ) t
$$;

-- 4. Interventions (par douar et/ou statut)
CREATE OR REPLACE FUNCTION api.chat_interventions(p_code_douar text DEFAULT NULL, p_statut text DEFAULT NULL,
                                                  p_commune text DEFAULT NULL, p_limite int DEFAULT 10)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp SET statement_timeout = '3s' AS $$
  SELECT coalesce(jsonb_agg(jsonb_strip_nulls(jsonb_build_object('titre', v.titre, 'statut', v.statut_libelle,
           'type', v.type_intervention_libelle, 'douar', coalesce(v.douar_nom_fr, v.douar_nom_ar),
           'code_douar', v.code_douar, 'commune', v.commune_fr, 'date_planifiee', v.date_planifiee,
           'debut', v.debut_reel, 'fin', v.fin_reelle, 'beneficiaires', v.nb_beneficiaires,
           'organisation_responsable', CASE WHEN v.responsable_type IN ('association','equipe_terrain','autorite_locale','entreprise')
                                            THEN v.responsable END,
           'nb_participants', v.nb_participants)) ORDER BY v.maj_le DESC), '[]')
  FROM (SELECT * FROM mart.v_interventions_suivi v
        WHERE (p_code_douar IS NULL OR v.code_douar = p_code_douar)
          AND (p_statut IS NULL OR v.statut = p_statut)
          AND (p_commune IS NULL OR v.commune_fr = (SELECT nom_fr FROM dwh.dim_commune WHERE code_commune = api.fn_resoudre_commune(p_commune)))
        ORDER BY v.maj_le DESC LIMIT least(greatest(coalesce(p_limite, 10), 1), 25)) v
$$;

-- 5. Services / ouvrages les plus proches d'un douar (KNN PostGIS)
CREATE OR REPLACE FUNCTION api.chat_services_proches(p_code_douar text, p_famille text DEFAULT NULL, p_limite int DEFAULT 5)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp SET statement_timeout = '3s' AS $$
  SELECT coalesce(jsonb_agg(x ORDER BY (x->>'distance_km')::numeric), '[]') FROM (
    SELECT jsonb_build_object('nom', coalesce(i.nom, i.type_source), 'categorie', i.categorie, 'famille', i.famille,
             'distance_vol_oiseau_km', round((ST_Distance(i.geom, d.geom)/1000)::numeric, 1),
             'distance_km', round((ST_Distance(i.geom, d.geom)/1000)::numeric, 1),
             'lat', i.lat, 'lng', i.lng) AS x
    FROM dwh.dim_douar d
    JOIN dwh.dim_infrastructure i ON i.est_courant AND i.geom IS NOT NULL AND NOT i.doublon_possible
     AND (p_famille IS NULL OR i.famille = p_famille)
    WHERE d.est_courant AND d.code_douar = p_code_douar AND d.geom IS NOT NULL
    ORDER BY i.geom <-> d.geom
    LIMIT least(greatest(coalesce(p_limite, 5), 1), 10)
  ) s
$$;

-- 6. Aidants disponibles autour d'un point — AGRÉGÉ (aucune identité individuelle)
CREATE OR REPLACE FUNCTION api.chat_aidants_proches(p_lat numeric, p_lng numeric, p_rayon_km numeric DEFAULT 30,
                                                    p_type_intervention text DEFAULT NULL)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp SET statement_timeout = '3s' AS $$
  WITH pt AS (SELECT ST_SetSRID(ST_MakePoint(p_lng, p_lat), 4326)::geography AS g,
                     least(greatest(coalesce(p_rayon_km, 30), 1), 100) * 1000 AS r)
  SELECT jsonb_build_object(
    'rayon_km', (SELECT r/1000 FROM pt),
    'total', count(*),
    'par_type', coalesce((SELECT jsonb_object_agg(type_acteur, n) FROM (
        SELECT a2.type_acteur, count(*) n FROM app.acteur a2, pt
         WHERE a2.role_acteur = 'aidant' AND a2.est_actif AND a2.est_disponible AND ST_DWithin(a2.geom, pt.g, pt.r)
           AND (p_type_intervention IS NULL OR p_type_intervention = ANY(a2.competences)
                OR EXISTS (SELECT 1 FROM app.offre_aide o WHERE o.acteur_id = a2.acteur_id AND o.statut = 'active'
                            AND o.type_intervention_code = p_type_intervention))
         GROUP BY 1) t), '{}'),
    'organisations', coalesce((SELECT jsonb_agg(DISTINCT coalesce(a3.organisation, a3.nom_affiche)) FROM app.acteur a3, pt
         WHERE a3.role_acteur = 'aidant' AND a3.est_actif AND a3.est_disponible AND a3.est_verifie
           AND a3.type_acteur IN ('association','equipe_terrain','autorite_locale','entreprise')
           AND ST_DWithin(a3.geom, pt.g, pt.r)), '[]'))
  FROM app.acteur a, pt
  WHERE a.role_acteur = 'aidant' AND a.est_actif AND a.est_disponible AND ST_DWithin(a.geom, pt.g, pt.r)
    AND (p_type_intervention IS NULL OR p_type_intervention = ANY(a.competences)
         OR EXISTS (SELECT 1 FROM app.offre_aide o WHERE o.acteur_id = a.acteur_id AND o.statut = 'active'
                     AND o.type_intervention_code = p_type_intervention))
$$;

-- 7. Statistiques d'une commune
CREATE OR REPLACE FUNCTION api.chat_stats_commune(p_commune text)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp SET statement_timeout = '3s' AS $$
  SELECT to_jsonb(k) - 'geom' FROM mart.mv_kpi_commune k WHERE k.code_commune = api.fn_resoudre_commune(p_commune)
$$;

-- 8. Besoins non couverts
CREATE OR REPLACE FUNCTION api.chat_besoins_non_couverts(p_commune text DEFAULT NULL, p_limite int DEFAULT 10)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp SET statement_timeout = '3s' AS $$
  SELECT coalesce(jsonb_agg(jsonb_build_object('code_douar', b.code_douar, 'douar', b.nom_ar, 'commune', b.commune_fr,
           'type', b.type_intervention_code, 'urgence', b.urgence, 'nb_personnes', b.nb_personnes,
           'attente_h', b.attente_h) ORDER BY b.urgence DESC, b.attente_h DESC), '[]')
  FROM (SELECT * FROM mart.v_besoins_non_couverts b
         WHERE p_commune IS NULL OR b.commune_fr = (SELECT nom_fr FROM dwh.dim_commune WHERE code_commune = api.fn_resoudre_commune(p_commune))
         ORDER BY b.urgence DESC, b.attente_h DESC LIMIT least(greatest(coalesce(p_limite,10),1),25)) b
$$;

-- -----------------------------------------------------------------------------
-- FONCTIONS BACKEND
-- -----------------------------------------------------------------------------

-- GeoJSON des douars pour Google Maps (data layer) avec filtre bbox optionnel
CREATE OR REPLACE FUNCTION api.douars_geojson(p_sud numeric DEFAULT NULL, p_ouest numeric DEFAULT NULL,
                                              p_nord numeric DEFAULT NULL, p_est numeric DEFAULT NULL,
                                              p_niveau_min text DEFAULT NULL)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT jsonb_build_object('type', 'FeatureCollection', 'features', coalesce(jsonb_agg(jsonb_build_object(
    'type', 'Feature', 'id', s.code_douar,
    'geometry', jsonb_build_object('type', 'Point', 'coordinates', jsonb_build_array(s.lng, s.lat)),
    'properties', jsonb_strip_nulls(jsonb_build_object('code_douar', s.code_douar, 'nom_ar', s.nom_ar,
       'nom_fr', s.nom_fr, 'commune', s.commune_fr, 'population', s.population,
       'niveau_risque', s.niveau_risque, 'couleur', s.couleur_hex, 'score_risque', s.score_risque,
       'indice_isolement', s.indice_isolement, 'classe_isolement', s.classe_isolement,
       'score_priorite', s.score_priorite, 'precision', s.geocodage_methode,
       'demandes_ouvertes', s.nb_demandes_ouvertes, 'interventions_actives', s.nb_interventions_actives)))), '[]'))
  FROM mart.v_douar_situation s
  LEFT JOIN ref.niveau_risque nr ON nr.code = s.niveau_risque
  WHERE s.lat IS NOT NULL
    AND (p_sud IS NULL OR (s.lat BETWEEN p_sud AND p_nord AND s.lng BETWEEN p_ouest AND p_est))
    AND (p_niveau_min IS NULL OR nr.niveau_id >= (SELECT niveau_id FROM ref.niveau_risque WHERE code = p_niveau_min))
$$;

-- Algorithme de mise en relation : aidants candidats pour une demande
--   score = 0.45 proximité (dans le rayon d'action) + 0.30 adéquation du type
--         + 0.15 vérifié + 0.10 capacité/offre active
CREATE OR REPLACE FUNCTION api.suggerer_aidants(p_demande_id uuid, p_limite int DEFAULT 10)
RETURNS TABLE (acteur_id uuid, nom_affiche text, type_acteur text, organisation text, distance_km numeric,
               a_offre_active boolean, competence_ok boolean, est_verifie boolean, score numeric)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
  WITH dem AS (
    SELECT d.demande_id, d.type_intervention_code AS t,
           coalesce(CASE WHEN d.lat IS NOT NULL THEN ST_SetSRID(ST_MakePoint(d.lng, d.lat),4326)::geography END, dd.geom) AS g
    FROM app.demande_aide d
    LEFT JOIN dwh.dim_douar dd ON dd.code_douar = d.code_douar AND dd.est_courant
    WHERE d.demande_id = p_demande_id
  ), c AS (
    SELECT a.acteur_id, a.nom_affiche, a.type_acteur, a.organisation, a.est_verifie, a.rayon_action_km,
           round((ST_Distance(a.geom, dem.g)/1000)::numeric, 1) AS km,
           EXISTS (SELECT 1 FROM app.offre_aide o WHERE o.acteur_id = a.acteur_id AND o.statut = 'active'
                    AND o.type_intervention_code = dem.t
                    AND (o.disponible_au IS NULL OR o.disponible_au >= current_date)) AS offre,
           dem.t = ANY(a.competences) AS comp
    FROM app.acteur a, dem
    WHERE a.role_acteur = 'aidant' AND a.est_actif AND a.est_disponible AND a.geom IS NOT NULL
      AND ST_DWithin(a.geom, dem.g, a.rayon_action_km * 1000)
      AND NOT EXISTS (SELECT 1 FROM app.mise_en_relation m WHERE m.demande_id = dem.demande_id
                       AND m.acteur_id = a.acteur_id AND m.statut IN ('refusee','annulee'))
  )
  SELECT acteur_id, nom_affiche, type_acteur, organisation, km, offre, comp, est_verifie,
         round(0.45 * (1 - least(km / rayon_action_km, 1)) + 0.30 * (CASE WHEN offre OR comp THEN 1 ELSE 0 END)
               + 0.15 * est_verifie::int + 0.10 * offre::int, 4) AS score
  FROM c
  ORDER BY score DESC, km
  LIMIT least(greatest(coalesce(p_limite, 10), 1), 50)
$$;

-- Correction de position depuis Google Maps (glisser-déposer du marqueur)
CREATE OR REPLACE FUNCTION api.corriger_position_douar(p_code_douar text, p_lat numeric, p_lng numeric,
                                                       p_saisi_par text, p_commentaire text DEFAULT NULL)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
  INSERT INTO dwh.correction_position (objet_type, objet_code, lat, lng, saisi_par, commentaire)
  VALUES ('douar', p_code_douar, p_lat, p_lng, p_saisi_par, p_commentaire)
  ON CONFLICT (objet_type, objet_code) DO UPDATE SET lat = EXCLUDED.lat, lng = EXCLUDED.lng,
     saisi_par = EXCLUDED.saisi_par, commentaire = EXCLUDED.commentaire, saisi_le = now();
  -- appliquée immédiatement (le prochain chargement la conservera : priorité « manuel »)
  UPDATE dwh.douar_geocodage SET lat = p_lat, lng = p_lng, methode = 'manuel', confiance = 1, calcule_le = now()
   WHERE code_douar = p_code_douar;
$$;

-- =============================================================================
-- DROITS
-- =============================================================================
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA api FROM PUBLIC;
REVOKE ALL ON SCHEMA dwh, staging, meta, app, ml, mart, ref FROM PUBLIC;

-- Chatbot : uniquement les outils chat_*
GRANT USAGE ON SCHEMA api TO rl_chatbot;
DO $$
DECLARE f record;
BEGIN
  FOR f IN SELECT p.oid::regprocedure AS sig, p.proname FROM pg_proc p
            JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'api' LOOP
    IF f.proname LIKE 'chat\_%' THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO rl_chatbot, rl_backend', f.sig);
    ELSE
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO rl_backend', f.sig);
    END IF;
  END LOOP;
END $$;

-- Backend web : CRUD sur app, lecture ref/mart
GRANT USAGE ON SCHEMA api, app, ref, mart TO rl_backend;
GRANT SELECT, INSERT, UPDATE ON ALL TABLES IN SCHEMA app TO rl_backend;
GRANT DELETE ON app.intervention_preuve, app.intervention_participant, app.offre_aide TO rl_backend;
GRANT USAGE ON ALL SEQUENCES IN SCHEMA app TO rl_backend;
GRANT SELECT ON ALL TABLES IN SCHEMA ref, mart TO rl_backend;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA app TO rl_backend;
-- helpers de normalisation utilisés par les vues
GRANT USAGE ON SCHEMA staging, meta, dwh TO rl_backend;
GRANT EXECUTE ON FUNCTION staging.norm_ar(text), staging.norm_lat(text), meta.param_num(text), meta.param(text),
                          dwh.fn_heures(timestamptz, timestamptz) TO rl_backend;

-- ETL : écriture staging/dwh/meta, lecture app, création de signalements ML
GRANT USAGE ON SCHEMA meta, staging, ref, dwh, app, ml, mart, api TO rl_etl;
GRANT ALL ON ALL TABLES IN SCHEMA meta, staging, dwh TO rl_etl;
GRANT ALL ON ALL SEQUENCES IN SCHEMA meta, staging, dwh TO rl_etl;
GRANT SELECT, INSERT ON ref.douar TO rl_etl;
GRANT SELECT ON ALL TABLES IN SCHEMA ref, app, ml, mart TO rl_etl;
GRANT INSERT, UPDATE ON app.signalement, app.journal_statut TO rl_etl;
GRANT USAGE ON ALL SEQUENCES IN SCHEMA app TO rl_etl;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA meta, staging, dwh, app TO rl_etl;

-- BI / dashboard en lecture
GRANT USAGE ON SCHEMA mart, dwh, ref, staging, meta TO rl_bi;
GRANT SELECT ON ALL TABLES IN SCHEMA mart, dwh, ref TO rl_bi;
