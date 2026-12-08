-- =============================================================================
-- RURALINK DWH — 07 : Synchronisation incrémentale app -> dwh
-- Principe : watermark sur maj_le (avec recouvrement de 5 min, sans risque car
-- tout est UPSERT) + watermark sur l'id du journal des statuts.
-- À lancer toutes les 5-15 min (pg_cron / cron / Cloud Scheduler) ou après écriture.
-- =============================================================================

CREATE OR REPLACE FUNCTION dwh.fn_heures(a timestamptz, b timestamptz) RETURNS numeric
LANGUAGE sql IMMUTABLE AS $$ SELECT round((extract(epoch FROM (b - a)) / 3600)::numeric, 1) $$;

CREATE OR REPLACE FUNCTION dwh.sp_sync_app() RETURNS jsonb
LANGUAGE plpgsql AS $$
DECLARE
  v_wm   timestamptz;
  v_id   bigint;
  v_now  timestamptz := now();
  r      jsonb := '{}';
  v_n    integer;
  t0     timestamptz := clock_timestamp();
BEGIN
  -- Évite deux synchronisations simultanées
  IF NOT pg_try_advisory_xact_lock(hashtext('dwh.sp_sync_app')) THEN
    RETURN jsonb_build_object('statut', 'deja_en_cours');
  END IF;

  INSERT INTO meta.watermark (cle) VALUES ('sync_app'), ('sync_journal') ON CONFLICT DO NOTHING;
  SELECT valeur_ts - interval '5 minutes' INTO v_wm FROM meta.watermark WHERE cle = 'sync_app' FOR UPDATE;
  SELECT valeur_id INTO v_id FROM meta.watermark WHERE cle = 'sync_journal' FOR UPDATE;

  -- 1) dim_acteur (SCD1, sans PII)
  INSERT INTO dwh.dim_acteur AS a (acteur_id, role_acteur, type_acteur, organisation, code_commune, code_douar,
                                   est_verifie, est_actif, date_inscription_key, maj_le)
  SELECT x.acteur_id, x.role_acteur, x.type_acteur,
         CASE WHEN x.type_acteur IN ('association','entreprise','autorite_locale','etablissement','equipe_terrain')
              THEN coalesce(x.organisation, x.nom_affiche) END,
         coalesce(x.code_commune, dwh.fn_code_commune(x.code_douar)), x.code_douar,
         x.est_verifie, x.est_actif, dwh.fn_date_key(x.cree_le::date), now()
  FROM app.acteur x WHERE x.maj_le >= v_wm
  ON CONFLICT (acteur_id) DO UPDATE SET role_acteur = EXCLUDED.role_acteur, type_acteur = EXCLUDED.type_acteur,
     organisation = EXCLUDED.organisation, code_commune = EXCLUDED.code_commune, code_douar = EXCLUDED.code_douar,
     est_verifie = EXCLUDED.est_verifie, est_actif = EXCLUDED.est_actif, maj_le = now();
  GET DIAGNOSTICS v_n = ROW_COUNT; r := r || jsonb_build_object('dim_acteur', v_n);

  -- 2) fait_signalement
  INSERT INTO dwh.fait_signalement AS f (signalement_id, douar_sk, type_signalement_sk, niveau_risque_sk, origine,
     prediction_sk, statut, date_creation_key, date_confirmation_key, date_resolution_key, delai_resolution_h,
     nb_interventions, maj_source_le)
  SELECT s.signalement_id, dwh.fn_douar_sk(s.code_douar, s.cree_le::date), ts.type_signalement_id, nr.niveau_id,
         s.origine,
         (SELECT p.prediction_sk FROM dwh.fait_prediction_risque p WHERE p.prediction_sk = s.prediction_sk),
         s.statut, dwh.fn_date_key(s.cree_le::date), dwh.fn_date_key(s.confirme_le::date),
         dwh.fn_date_key(s.resolu_le::date), dwh.fn_heures(s.cree_le, s.resolu_le),
         (SELECT count(*) FROM app.intervention i WHERE i.signalement_id = s.signalement_id),
         s.maj_le
  FROM app.signalement s
  JOIN ref.type_signalement ts ON ts.code = s.type_signalement_code
  LEFT JOIN ref.niveau_risque nr ON nr.code = s.niveau_risque_code
  WHERE s.maj_le >= v_wm
     OR s.signalement_id IN (SELECT signalement_id FROM app.intervention WHERE maj_le >= v_wm)
  ON CONFLICT (signalement_id) DO UPDATE SET niveau_risque_sk = EXCLUDED.niveau_risque_sk, statut = EXCLUDED.statut,
     prediction_sk = EXCLUDED.prediction_sk, date_confirmation_key = EXCLUDED.date_confirmation_key,
     date_resolution_key = EXCLUDED.date_resolution_key, delai_resolution_h = EXCLUDED.delai_resolution_h,
     nb_interventions = EXCLUDED.nb_interventions, maj_source_le = EXCLUDED.maj_source_le, maj_le = now();
  GET DIAGNOSTICS v_n = ROW_COUNT; r := r || jsonb_build_object('fait_signalement', v_n);

  -- 3) fait_demande_aide
  INSERT INTO dwh.fait_demande_aide AS f (demande_id, douar_sk, type_intervention_sk, beneficiaire_sk, signalement_id,
     urgence, nb_personnes, quantite_demandee, statut, date_creation_key, date_satisfaction_key,
     delai_1re_mise_en_relation_h, delai_satisfaction_h, nb_mises_en_relation, maj_source_le)
  SELECT d.demande_id, dwh.fn_douar_sk(d.code_douar, d.cree_le::date), ti.type_intervention_id,
         (SELECT acteur_sk FROM dwh.dim_acteur a WHERE a.acteur_id = d.beneficiaire_id),
         d.signalement_id, d.urgence, d.nb_personnes, d.quantite, d.statut,
         dwh.fn_date_key(d.cree_le::date), dwh.fn_date_key(d.satisfaite_le::date),
         dwh.fn_heures(d.cree_le, (SELECT min(m.cree_le) FROM app.mise_en_relation m WHERE m.demande_id = d.demande_id)),
         dwh.fn_heures(d.cree_le, d.satisfaite_le),
         (SELECT count(*) FROM app.mise_en_relation m WHERE m.demande_id = d.demande_id), d.maj_le
  FROM app.demande_aide d
  JOIN ref.type_intervention ti ON ti.code = d.type_intervention_code
  WHERE d.maj_le >= v_wm
     OR d.demande_id IN (SELECT demande_id FROM app.mise_en_relation WHERE maj_le >= v_wm)
  ON CONFLICT (demande_id) DO UPDATE SET statut = EXCLUDED.statut, urgence = EXCLUDED.urgence,
     nb_personnes = EXCLUDED.nb_personnes, quantite_demandee = EXCLUDED.quantite_demandee,
     beneficiaire_sk = EXCLUDED.beneficiaire_sk, date_satisfaction_key = EXCLUDED.date_satisfaction_key,
     delai_1re_mise_en_relation_h = EXCLUDED.delai_1re_mise_en_relation_h,
     delai_satisfaction_h = EXCLUDED.delai_satisfaction_h, nb_mises_en_relation = EXCLUDED.nb_mises_en_relation,
     maj_source_le = EXCLUDED.maj_source_le, maj_le = now();
  GET DIAGNOSTICS v_n = ROW_COUNT; r := r || jsonb_build_object('fait_demande_aide', v_n);

  -- 4) fait_intervention
  INSERT INTO dwh.fait_intervention AS f (intervention_id, douar_sk, type_intervention_sk, responsable_sk, demande_id,
     signalement_id, statut, date_creation_key, date_planifiee_key, date_debut_key, date_fin_key, duree_h,
     delai_depuis_demande_h, nb_participants, nb_preuves, nb_beneficiaires, quantite_livree, cout_estime_mad,
     maj_source_le)
  SELECT i.intervention_id, dwh.fn_douar_sk(i.code_douar, i.cree_le::date), ti.type_intervention_id,
         (SELECT acteur_sk FROM dwh.dim_acteur a WHERE a.acteur_id = i.responsable_id),
         i.demande_id, i.signalement_id, i.statut,
         dwh.fn_date_key(i.cree_le::date), dwh.fn_date_key(i.date_planifiee::date),
         dwh.fn_date_key(i.debut_reel::date), dwh.fn_date_key(i.fin_reelle::date),
         dwh.fn_heures(i.debut_reel, i.fin_reelle),
         dwh.fn_heures((SELECT d.cree_le FROM app.demande_aide d WHERE d.demande_id = i.demande_id), coalesce(i.debut_reel, i.date_planifiee)),
         (SELECT count(*) FROM app.intervention_participant p WHERE p.intervention_id = i.intervention_id),
         (SELECT count(*) FROM app.intervention_preuve p WHERE p.intervention_id = i.intervention_id),
         i.nb_beneficiaires, i.quantite_livree, i.cout_estime_mad, i.maj_le
  FROM app.intervention i
  JOIN ref.type_intervention ti ON ti.code = i.type_intervention_code
  WHERE i.maj_le >= v_wm
     OR i.intervention_id IN (SELECT intervention_id FROM app.intervention_participant WHERE ajoute_le >= v_wm
                              UNION SELECT intervention_id FROM app.intervention_preuve WHERE horodatage >= v_wm)
  ON CONFLICT (intervention_id) DO UPDATE SET statut = EXCLUDED.statut, responsable_sk = EXCLUDED.responsable_sk,
     date_planifiee_key = EXCLUDED.date_planifiee_key, date_debut_key = EXCLUDED.date_debut_key,
     date_fin_key = EXCLUDED.date_fin_key, duree_h = EXCLUDED.duree_h,
     delai_depuis_demande_h = EXCLUDED.delai_depuis_demande_h, nb_participants = EXCLUDED.nb_participants,
     nb_preuves = EXCLUDED.nb_preuves, nb_beneficiaires = EXCLUDED.nb_beneficiaires,
     quantite_livree = EXCLUDED.quantite_livree, cout_estime_mad = EXCLUDED.cout_estime_mad,
     maj_source_le = EXCLUDED.maj_source_le, maj_le = now();
  GET DIAGNOSTICS v_n = ROW_COUNT; r := r || jsonb_build_object('fait_intervention', v_n);

  -- 5) fait_evenement_statut (append-only, watermark sur id)
  INSERT INTO dwh.fait_evenement_statut (evenement_id, entite, entite_id, ancien_statut, nouveau_statut,
                                         date_key, horodatage, acteur_sk)
  SELECT j.id, j.entite, j.entite_id, j.ancien, j.nouveau, dwh.fn_date_key(j.change_le::date), j.change_le,
         (SELECT a.acteur_sk FROM dwh.dim_acteur a JOIN app.acteur x USING (acteur_id)
           WHERE x.utilisateur_id = j.change_par LIMIT 1)
  FROM app.journal_statut j WHERE j.id > v_id
  ON CONFLICT (evenement_id) DO NOTHING;
  GET DIAGNOSTICS v_n = ROW_COUNT; r := r || jsonb_build_object('fait_evenement_statut', v_n);

  UPDATE meta.watermark SET valeur_ts = v_now, maj_le = now() WHERE cle = 'sync_app';
  UPDATE meta.watermark SET valeur_id = coalesce((SELECT max(id) FROM app.journal_statut), v_id), maj_le = now()
   WHERE cle = 'sync_journal';

  PERFORM meta.log('sync_app', NULL, NULL, t0, r::text);
  RETURN r;
END $$;
