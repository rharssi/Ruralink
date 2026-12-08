-- =============================================================================
-- RURALINK DWH — 06 : ML (features, prédictions, génération de signalements)
-- =============================================================================

-- -----------------------------------------------------------------------------
-- Vue de features (1 ligne par douar courant) — entrée du modèle de risque
-- -----------------------------------------------------------------------------
CREATE OR REPLACE VIEW ml.v_features_douar AS
WITH acc AS (
  SELECT DISTINCT ON (dd.code_douar) dd.code_douar, f.*
  FROM dwh.fait_accessibilite_douar f JOIN dwh.dim_douar dd USING (douar_sk)
  ORDER BY dd.code_douar, f.date_mesure_key DESC, (f.source_mesure = 'HCP_RGPH2024')
), pop AS (
  SELECT DISTINCT ON (dd.code_douar) dd.code_douar, p.population, p.menages
  FROM dwh.fait_population_douar p JOIN dwh.dim_douar dd USING (douar_sk)
  ORDER BY dd.code_douar, p.millesime DESC
), ind AS (
  SELECT DISTINCT ON (commune_sk) * FROM dwh.fait_indicateurs_commune ORDER BY commune_sk, millesime DESC
), meteo AS (   -- prévisions des 3 prochains jours, dernière émission, station la plus proche
  SELECT pds.code_douar,
         sum(m.precipitation_mm) AS precip_prevue_72h_mm,
         max(m.precipitation_mm) AS precip_max_jour_mm,
         sum(m.neige_cm)         AS neige_prevue_72h_cm,
         min(m.temp_min_c)       AS temp_min_prevue_c,
         max(m.vent_rafale_kmh)  AS rafale_max_kmh,
         max(m.vigilance)        AS vigilance_max
  FROM dwh.pont_douar_station pds
  JOIN LATERAL (
    SELECT DISTINCT ON (date_key) * FROM dwh.fait_meteo_journaliere x
     WHERE x.station_sk = pds.station_sk AND x.type_donnee = 'prevision'
       AND x.date_key BETWEEN dwh.fn_date_key(current_date) AND dwh.fn_date_key(current_date + 2)
     ORDER BY date_key, date_emission_key DESC) m ON true
  WHERE pds.rang = 1
  GROUP BY pds.code_douar
), pluie7 AS (  -- cumul observé des 7 derniers jours (sols saturés)
  SELECT pds.code_douar, sum(m.precipitation_mm) AS precip_obs_7j_mm
  FROM dwh.pont_douar_station pds
  JOIN dwh.fait_meteo_journaliere m ON m.station_sk = pds.station_sk AND m.type_donnee = 'observation'
   AND m.date_key BETWEEN dwh.fn_date_key(current_date - 7) AND dwh.fn_date_key(current_date - 1)
  WHERE pds.rang = 1 GROUP BY pds.code_douar
), normale AS (
  SELECT n.precipitation_mm AS precip_normale_mois_mm, n.jours_pluie AS jours_pluie_normale_mois
  FROM dwh.fait_climat_normale_mensuelle n JOIN dwh.dim_station_meteo s USING (station_sk)
  WHERE s.code_station = 'CHEFCHAOUEN_PROV' AND n.mois = extract(month FROM current_date)
  LIMIT 1
), barrage AS (
  SELECT DISTINCT ON (pb.code_douar) pb.code_douar, pb.distance_km AS dist_barrage_km, pb.est_aval,
         (i.attributs->>'capacite_mm3')::numeric AS capacite_barrage_mm3, e.taux_remplissage_pct
  FROM dwh.pont_douar_barrage pb
  JOIN dwh.dim_infrastructure i USING (infra_sk)
  LEFT JOIN LATERAL (SELECT taux_remplissage_pct FROM dwh.fait_etat_barrage eb
                      WHERE eb.infra_sk = pb.infra_sk ORDER BY date_key DESC LIMIT 1) e ON true
  ORDER BY pb.code_douar, pb.distance_km
), historique AS (
  SELECT code_douar,
         count(*) FILTER (WHERE statut IN ('confirme','en_traitement','resolu') AND cree_le > now() - interval '365 days') AS nb_signalements_confirmes_365j,
         count(*) FILTER (WHERE statut = 'faux_positif') AS nb_faux_positifs
  FROM app.signalement GROUP BY code_douar
)
SELECT d.code_douar, d.douar_sk, d.nom_ar, d.code_commune, d.type_douar,
       d.lat, d.lng, d.geocodage_confiance, d.distance_chefchaouen_km,
       pop.population, pop.menages,
       acc.dist_route_goudronnee_km, acc.dist_route_carrossable_km, acc.dist_ecole_primaire_km,
       acc.dist_college_lycee_km, acc.dist_centre_sante_km, acc.dist_marche_km,
       acc.idx_route, acc.idx_sante, acc.idx_marche, acc.indice_isolement,
       ind.ipm_pct, ind.taux_pauvrete_pct, ind.taux_vulnerabilite_pct, ind.eau_courante_pct,
       ind.electricite_pct, ind.taux_analphabetisme_pct, ind.taux_handicap_pct,
       eau.dist_eau_km,
       b.dist_barrage_km, b.est_aval, b.capacite_barrage_mm3, b.taux_remplissage_pct,
       coalesce(me.precip_prevue_72h_mm, 0) AS precip_prevue_72h_mm, me.precip_max_jour_mm,
       coalesce(me.neige_prevue_72h_cm, 0) AS neige_prevue_72h_cm, me.temp_min_prevue_c,
       me.rafale_max_kmh, coalesce(me.vigilance_max, 0) AS vigilance_max,
       coalesce(p7.precip_obs_7j_mm, 0) AS precip_obs_7j_mm,
       nm.precip_normale_mois_mm, nm.jours_pluie_normale_mois,
       coalesce(h.nb_signalements_confirmes_365j, 0) AS nb_signalements_confirmes_365j,
       coalesce(h.nb_faux_positifs, 0) AS nb_faux_positifs,
       (me.code_douar IS NOT NULL) AS a_prevision_meteo
FROM dwh.dim_douar d
LEFT JOIN pop  ON pop.code_douar = d.code_douar
LEFT JOIN acc  ON acc.code_douar = d.code_douar
LEFT JOIN ind  ON ind.commune_sk = d.commune_sk
LEFT JOIN meteo me ON me.code_douar = d.code_douar
LEFT JOIN pluie7 p7 ON p7.code_douar = d.code_douar
LEFT JOIN barrage b ON b.code_douar = d.code_douar
LEFT JOIN historique h ON h.code_douar = d.code_douar
LEFT JOIN normale nm ON true
LEFT JOIN LATERAL (
  SELECT round((ST_Distance(g.geom, d.geom)/1000)::numeric, 2) AS dist_eau_km
  FROM dwh.dim_geographie g
  WHERE g.categorie IN ('oued','plan_eau','cascade','source') AND g.geom IS NOT NULL AND d.geom IS NOT NULL
  ORDER BY g.geom <-> d.geom LIMIT 1) eau ON true
WHERE d.est_courant;

-- Labels pour l'entraînement supervisé (quand l'historique terrain existe) :
-- un douar est « positif » à la date J s'il a eu un signalement confirmé dans les 72 h.
CREATE OR REPLACE VIEW ml.v_labels_signalement AS
SELECT s.code_douar, date_trunc('day', s.cree_le)::date AS date_ref, s.type_signalement_code,
       (s.statut IN ('confirme','en_traitement','resolu'))::int AS label
FROM app.signalement s
WHERE s.statut <> 'ouvert';

-- -----------------------------------------------------------------------------
-- Upsert d'une exécution de modèle (idempotent : rejouer le même run ne duplique rien)
--   p_modele      : {"nom","version","algorithme","cible","features","hyperparametres","metriques","activer"}
--   p_predictions : [{"code_douar","predit_le","horizon_h","score","type_signalement",
--                     "probabilites","facteurs","features","precip_prevue_72h_mm","dist_barrage_km"}]
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION dwh.sp_upsert_predictions(p_modele jsonb, p_predictions jsonb, p_batch bigint DEFAULT NULL)
RETURNS TABLE (modele_sk integer, nb_predictions integer)
LANGUAGE plpgsql AS $$
#variable_conflict use_column
DECLARE v_modele integer; v_n integer; t0 timestamptz := clock_timestamp();
BEGIN
  INSERT INTO dwh.dim_modele_ml AS m (nom, version, algorithme, cible, features, hyperparametres, metriques, entraine_le)
  VALUES (p_modele->>'nom', p_modele->>'version', p_modele->>'algorithme', p_modele->>'cible',
          coalesce(p_modele->'features','[]'), coalesce(p_modele->'hyperparametres','{}'),
          coalesce(p_modele->'metriques','{}'), (p_modele->>'entraine_le')::timestamptz)
  ON CONFLICT (nom, version) DO UPDATE SET metriques = EXCLUDED.metriques, algorithme = EXCLUDED.algorithme,
     features = EXCLUDED.features, hyperparametres = EXCLUDED.hyperparametres
  RETURNING m.modele_sk INTO v_modele;

  IF coalesce((p_modele->>'activer')::boolean, false) THEN
    UPDATE dwh.dim_modele_ml SET est_actif = false WHERE nom = p_modele->>'nom' AND dim_modele_ml.modele_sk <> v_modele AND est_actif;
    UPDATE dwh.dim_modele_ml SET est_actif = true  WHERE dim_modele_ml.modele_sk = v_modele;
  END IF;

  INSERT INTO dwh.fait_prediction_risque AS f (douar_sk, modele_sk, date_prediction_key, predit_le, horizon_h,
     date_cible_key, score_risque, niveau_risque_sk, type_signalement_sk, probabilites, facteurs, features,
     precip_prevue_72h_mm, dist_barrage_km, batch_id)
  SELECT dwh.fn_douar_sk(p->>'code_douar', (p->>'predit_le')::timestamptz::date), v_modele,
         dwh.fn_date_key((p->>'predit_le')::timestamptz::date), (p->>'predit_le')::timestamptz,
         coalesce((p->>'horizon_h')::smallint, 72),
         dwh.fn_date_key(((p->>'predit_le')::timestamptz + make_interval(hours => coalesce((p->>'horizon_h')::int, 72)))::date),
         round((p->>'score')::numeric, 4), ref.fn_niveau_depuis_score((p->>'score')::numeric),
         ts.type_signalement_id,
         coalesce(p->'probabilites','{}'), coalesce(p->'facteurs','[]'), coalesce(p->'features','{}'),
         (p->>'precip_prevue_72h_mm')::numeric, (p->>'dist_barrage_km')::numeric, p_batch
  FROM jsonb_array_elements(p_predictions) p
  LEFT JOIN ref.type_signalement ts ON ts.code = p->>'type_signalement'
  WHERE dwh.fn_douar_sk(p->>'code_douar', (p->>'predit_le')::timestamptz::date) IS NOT NULL
  ON CONFLICT (douar_sk, modele_sk, predit_le, horizon_h) DO UPDATE SET
     score_risque = EXCLUDED.score_risque, niveau_risque_sk = EXCLUDED.niveau_risque_sk,
     type_signalement_sk = EXCLUDED.type_signalement_sk, probabilites = EXCLUDED.probabilites,
     facteurs = EXCLUDED.facteurs, features = EXCLUDED.features,
     precip_prevue_72h_mm = EXCLUDED.precip_prevue_72h_mm, dist_barrage_km = EXCLUDED.dist_barrage_km;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  PERFORM meta.log('fait_prediction_risque', p_batch, v_n, t0, p_modele->>'nom' || ' ' || (p_modele->>'version'));
  RETURN QUERY SELECT v_modele, v_n;
END $$;

-- -----------------------------------------------------------------------------
-- Génération / mise à jour des signalements à partir d'une exécution ML
--   * niveau >= paramètre 'signalement_niveau_min' : crée OU met à jour (escalade)
--     l'unique signalement ML ouvert du douar pour ce type
--   * signalement ML encore « ouvert » (non confirmé) dont le nouveau score est
--     retombé sous le seuil : clôture automatique (resolu_auto)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app.sp_generer_signalements_ml(p_modele_sk integer, p_predit_le timestamptz)
RETURNS TABLE (crees_ou_maj integer, clos_auto integer)
LANGUAGE plpgsql AS $$
#variable_conflict use_column
DECLARE v_seuil smallint; v_a integer; v_b integer;
BEGIN
  SELECT niveau_id INTO v_seuil FROM ref.niveau_risque WHERE code = meta.param('signalement_niveau_min');

  WITH run AS (
    SELECT d.code_douar, coalesce(ts.code, 'autre') AS type_code, nr.code AS niveau_code,
           f.score_risque, f.prediction_sk, f.niveau_risque_sk, f.facteurs
    FROM dwh.fait_prediction_risque f
    JOIN dwh.dim_douar d USING (douar_sk)
    JOIN ref.niveau_risque nr ON nr.niveau_id = f.niveau_risque_sk
    LEFT JOIN ref.type_signalement ts ON ts.type_signalement_id = f.type_signalement_sk
    WHERE f.modele_sk = p_modele_sk AND f.predit_le = p_predit_le
  ), up AS (
    INSERT INTO app.signalement AS s (code_douar, type_signalement_code, niveau_risque_code, origine,
                                      prediction_sk, score_risque, description)
    SELECT code_douar, type_code, niveau_code, 'ml', prediction_sk, score_risque,
           'Signalement automatique (score ' || round(score_risque, 2) || '). Facteurs : ' ||
           coalesce((SELECT string_agg(x->>'facteur', ', ') FROM jsonb_array_elements(facteurs) x), 'n/d')
    FROM run WHERE niveau_risque_sk >= v_seuil
    ON CONFLICT (code_douar, type_signalement_code)
      WHERE origine = 'ml' AND statut IN ('ouvert','confirme','en_traitement')
    DO UPDATE SET niveau_risque_code = EXCLUDED.niveau_risque_code, score_risque = EXCLUDED.score_risque,
                  prediction_sk = EXCLUDED.prediction_sk, description = EXCLUDED.description
    WHERE (s.niveau_risque_code, s.score_risque) IS DISTINCT FROM (EXCLUDED.niveau_risque_code, EXCLUDED.score_risque)
    RETURNING 1
  )
  SELECT count(*) INTO v_a FROM up;

  -- probabilité du TYPE du signalement dans le nouveau run (et pas seulement du risque dominant)
  UPDATE app.signalement s SET statut = 'resolu_auto',
         description = coalesce(s.description, '') || ' | Clos auto : probabilité retombée à ' || round(r.p, 2)
    FROM (SELECT d.code_douar, t.code AS type_code,
                 coalesce((f.probabilites->>t.code)::numeric,
                          CASE WHEN f.type_signalement_sk = t.type_signalement_id THEN f.score_risque ELSE 0 END) AS p
            FROM dwh.fait_prediction_risque f JOIN dwh.dim_douar d USING (douar_sk)
            CROSS JOIN ref.type_signalement t
           WHERE f.modele_sk = p_modele_sk AND f.predit_le = p_predit_le) r
   WHERE s.origine = 'ml' AND s.statut = 'ouvert' AND s.code_douar = r.code_douar
     AND s.type_signalement_code = r.type_code AND ref.fn_niveau_depuis_score(r.p) < v_seuil;
  GET DIAGNOSTICS v_b = ROW_COUNT;

  RETURN QUERY SELECT v_a, v_b;
END $$;
