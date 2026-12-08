-- =============================================================================
-- RURALINK — 13 : section « Interventions » du site (index.html, onglet Interventions)
--
-- Le site enregistre les interventions dans la table opérationnelle app.intervention
-- (sql/04_app_operationnel.sql) via chatbot/server.js :
--     GET   /api/interventions              -> api.site_interventions()
--     POST  /api/interventions              -> api.site_intervention_creer(jsonb)
--     PATCH /api/interventions/:id/statut   -> api.site_intervention_statut(uuid, text, jsonb)
--
-- Tout ce qui existe déjà s'applique automatiquement :
--   * transitions de statut vérifiées (ref.transition_statut) : une intervention réalisée
--     ou annulée ne peut plus changer ;
--   * horodatages début / fin, journal des statuts (app.journal_statut) ;
--   * synchronisation vers le DWH (dwh.sp_sync_app -> dwh.fait_intervention).
--
-- Le JSON renvoyé a exactement le format utilisé par js/app.js (champs courts).
-- À exécuter après 00 à 12 :  psql -U postgres -d ruralink -f sql/13_interventions_site.sql
-- =============================================================================

-- qui a créé l'intervention (compte aidant connecté, voir 15_comptes_aidants.sql)
ALTER TABLE app.intervention ADD COLUMN IF NOT EXISTS cree_par_utilisateur uuid REFERENCES app.utilisateur(utilisateur_id);

-- Nombre positif lu dans un champ JSON (nombre ou texte), sinon NULL
CREATE OR REPLACE FUNCTION api.fn_num(p jsonb) RETURNS numeric
LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE
           WHEN jsonb_typeof(p) = 'number' THEN greatest((p #>> '{}')::numeric, 0)
           WHEN jsonb_typeof(p) = 'string' AND btrim(p #>> '{}') ~ '^[0-9]+([.,][0-9]+)?$'
             THEN replace(btrim(p #>> '{}'), ',', '.')::numeric
         END
$$;

-- Une intervention au format du site
CREATE OR REPLACE FUNCTION api.site_intervention_json(p_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT jsonb_build_object(
           'id',             i.intervention_id,
           'douar',          i.code_douar,
           'type',           i.type_intervention_code,
           'titre',          i.titre,
           'statut',         i.statut,
           'org',            a.nom_affiche,
           'org_type',       a.type_acteur,
           'date_planifiee', to_char(i.date_planifiee AT TIME ZONE 'Africa/Casablanca', 'YYYY-MM-DD'),
           'debut',          i.debut_reel,
           'fin',            i.fin_reelle,
           'nb_benef',       i.nb_beneficiaires,
           'quantite',       i.quantite_livree,
           'unite',          i.unite,
           'cout',           i.cout_estime_mad,
           'notes',          i.notes,
           'motif',          i.motif_annulation,
           'demande',        i.demande_id,
           'cree_le',        i.cree_le,
           'maj_le',         i.maj_le,
           'hist', coalesce((
              SELECT jsonb_agg(jsonb_build_object('de', j.ancien, 'vers', j.nouveau, 'le', j.change_le)
                               ORDER BY j.change_le, j.id)
              FROM app.journal_statut j
              WHERE j.entite = 'intervention' AND j.entite_id = i.intervention_id), '[]'::jsonb))
  FROM app.intervention i
  LEFT JOIN app.acteur a ON a.acteur_id = i.responsable_id
  WHERE i.intervention_id = p_id
$$;

-- Liste (la plus récente d'abord), filtrable par douar
CREATE OR REPLACE FUNCTION api.site_interventions(p_code_douar text DEFAULT NULL, p_limite int DEFAULT 2000)
RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp SET statement_timeout = '5s' AS $$
  SELECT coalesce(jsonb_agg(api.site_intervention_json(x.intervention_id) ORDER BY x.maj_le DESC), '[]'::jsonb)
  FROM (SELECT intervention_id, maj_le
        FROM app.intervention
        WHERE p_code_douar IS NULL OR code_douar = p_code_douar
        ORDER BY maj_le DESC
        LIMIT least(greatest(coalesce(p_limite, 2000), 1), 5000)) x
$$;

-- Création. p = {douar, type, titre, org, org_type, date_planifiee 'AAAA-MM-JJ',
--                nb_benef, quantite, unite, cout, notes, demande (uuid du besoin déclaré, facultatif)}
-- L'aidant (org) est retrouvé par son nom et son type dans app.acteur, ou créé
-- (sans aucune donnée personnelle : nom affiché / nom d'organisation seulement).
CREATE OR REPLACE FUNCTION api.site_intervention_creer(p jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_douar  text := btrim(coalesce(p->>'douar', ''));
  v_type   text := btrim(coalesce(p->>'type', ''));
  v_org    text := left(btrim(coalesce(p->>'org', '')), 80);
  v_orgt   text := coalesce(nullif(p->>'org_type', ''), 'association');
  v_titre  text;
  v_date   timestamptz;
  v_acteur uuid;
  v_id     uuid;
  v_dem    uuid;
  -- compte connecté : ajouté par le serveur (jamais lu depuis le navigateur)
  v_user   uuid := CASE WHEN coalesce(p->>'_utilisateur', '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                        THEN (p->>'_utilisateur')::uuid END;
  v_uact   uuid;
  v_unom   text;
BEGIN
  IF v_user IS NOT NULL THEN
    SELECT acteur_id, nom_affiche INTO v_uact, v_unom
    FROM app.acteur WHERE utilisateur_id = v_user AND role_acteur = 'aidant'
    ORDER BY cree_le LIMIT 1;
    IF v_org = '' THEN v_org := coalesce(v_unom, ''); END IF;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM ref.douar WHERE code_douar = v_douar) THEN
    RAISE EXCEPTION 'Douar inconnu : %', v_douar USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM ref.type_intervention WHERE code = v_type) THEN
    RAISE EXCEPTION 'Type d''intervention inconnu : %', v_type USING ERRCODE = '22023';
  END IF;
  -- réponse à un besoin déclaré : même douar, besoin encore en attente
  IF coalesce(p->>'demande', '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
    SELECT demande_id INTO v_dem FROM app.demande_aide
     WHERE demande_id = (p->>'demande')::uuid AND code_douar = v_douar
       AND statut IN ('ouverte','en_relation');
    IF v_dem IS NULL THEN
      RAISE EXCEPTION 'Ce besoin n''est plus en attente (déjà pris en charge ou retiré).' USING ERRCODE = '22023';
    END IF;
  END IF;
  IF v_org = '' THEN
    RAISE EXCEPTION 'Indiquez qui intervient.' USING ERRCODE = '22023';
  END IF;
  IF v_orgt NOT IN ('donateur','benevole','association','equipe_terrain','autorite_locale','entreprise') THEN
    v_orgt := 'association';
  END IF;

  -- l'aidant connecté qui intervient sous son propre nom : son propre acteur
  IF v_uact IS NOT NULL AND lower(v_org) = lower(v_unom) THEN
    v_acteur := v_uact;
  ELSE
    SELECT acteur_id INTO v_acteur
    FROM app.acteur
    WHERE role_acteur = 'aidant' AND type_acteur = v_orgt AND lower(nom_affiche) = lower(v_org)
    ORDER BY cree_le
    LIMIT 1;
  END IF;
  IF v_acteur IS NULL THEN
    INSERT INTO app.acteur (role_acteur, type_acteur, nom_affiche, organisation, competences)
    VALUES ('aidant', v_orgt, v_org,
            CASE WHEN v_orgt IN ('association','equipe_terrain','autorite_locale','entreprise') THEN v_org END,
            ARRAY[v_type])
    RETURNING acteur_id INTO v_acteur;
  ELSE
    UPDATE app.acteur SET competences = array_append(competences, v_type)
    WHERE acteur_id = v_acteur AND NOT (v_type = ANY (competences));
  END IF;

  v_titre := left(coalesce(nullif(btrim(p->>'titre'), ''),
                           (SELECT libelle FROM ref.type_intervention WHERE code = v_type)), 120);
  IF coalesce(p->>'date_planifiee', '') ~ '^\d{4}-\d{2}-\d{2}$' THEN
    v_date := ((p->>'date_planifiee') || ' 09:00')::timestamp AT TIME ZONE 'Africa/Casablanca';
  END IF;

  INSERT INTO app.intervention (code_douar, type_intervention_code, responsable_id, titre, date_planifiee,
                                nb_beneficiaires, quantite_livree, unite, cout_estime_mad, notes, demande_id,
                                cree_par_utilisateur)
  VALUES (v_douar, v_type, v_acteur, v_titre, v_date,
          round(api.fn_num(p->'nb_benef'))::int,
          api.fn_num(p->'quantite'),
          coalesce(nullif(left(p->>'unite', 20), ''),
                   (SELECT unite_defaut FROM ref.type_intervention WHERE code = v_type)),
          api.fn_num(p->'cout'),
          nullif(left(btrim(coalesce(p->>'notes', '')), 1000), ''),
          v_dem, v_user)
  RETURNING intervention_id INTO v_id;

  INSERT INTO app.intervention_participant (intervention_id, acteur_id, role)
  VALUES (v_id, v_acteur, 'responsable')
  ON CONFLICT DO NOTHING;

  RETURN api.site_intervention_json(v_id);
END $$;

-- Changement de statut : en_cours | realisee | annulee
-- p = {nb_benef, quantite, note} pour « realisee », {motif} pour « annulee »
-- Une transition interdite lève l'erreur du trigger app.trg_statut (code 23514).
CREATE OR REPLACE FUNCTION api.site_intervention_statut(p_id uuid, p_statut text, p jsonb DEFAULT '{}'::jsonb)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_note text := nullif(left(btrim(coalesce(p->>'note', '')), 1000), '');
BEGIN
  IF NOT EXISTS (SELECT 1 FROM app.intervention WHERE intervention_id = p_id) THEN
    RAISE EXCEPTION 'Intervention introuvable.' USING ERRCODE = 'P0002';
  END IF;
  IF p_statut NOT IN ('en_cours','realisee','annulee') THEN
    RAISE EXCEPTION 'Statut inconnu : %', p_statut USING ERRCODE = '22023';
  END IF;
  IF p_statut = 'annulee' AND coalesce(btrim(p->>'motif'), '') = '' THEN
    RAISE EXCEPTION 'Indiquez le motif de l''annulation.' USING ERRCODE = '22023';
  END IF;

  UPDATE app.intervention
     SET statut           = p_statut,
         nb_beneficiaires = CASE WHEN p_statut = 'realisee'
                                 THEN coalesce(round(api.fn_num(p->'nb_benef'))::int, nb_beneficiaires)
                                 ELSE nb_beneficiaires END,
         quantite_livree  = CASE WHEN p_statut = 'realisee'
                                 THEN coalesce(api.fn_num(p->'quantite'), quantite_livree)
                                 ELSE quantite_livree END,
         notes            = CASE WHEN v_note IS NULL THEN notes ELSE concat_ws(E'\n', notes, v_note) END,
         motif_annulation = CASE WHEN p_statut = 'annulee' THEN left(btrim(p->>'motif'), 300)
                                 ELSE motif_annulation END
   WHERE intervention_id = p_id;

  -- intervention annulée : le besoin auquel elle répondait redevient « en attente »
  -- (sauf si une autre intervention active s'en occupe déjà)
  IF p_statut = 'annulee' THEN
    UPDATE app.demande_aide d SET statut = 'ouverte'
     WHERE d.demande_id = (SELECT demande_id FROM app.intervention WHERE intervention_id = p_id)
       AND d.statut = 'en_cours'
       AND NOT EXISTS (SELECT 1 FROM app.intervention i
                        WHERE i.demande_id = d.demande_id AND i.statut IN ('planifiee','en_cours'));
  END IF;

  RETURN api.site_intervention_json(p_id);
END $$;

-- Droits : seul le compte backend (et le propriétaire) peut appeler ces fonctions
REVOKE ALL ON FUNCTION api.site_intervention_json(uuid)                 FROM PUBLIC;
REVOKE ALL ON FUNCTION api.site_interventions(text, int)                FROM PUBLIC;
REVOKE ALL ON FUNCTION api.site_intervention_creer(jsonb)               FROM PUBLIC;
REVOKE ALL ON FUNCTION api.site_intervention_statut(uuid, text, jsonb)  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION api.fn_num(jsonb)                                TO rl_backend;
GRANT EXECUTE ON FUNCTION api.site_intervention_json(uuid)                 TO rl_backend;
GRANT EXECUTE ON FUNCTION api.site_interventions(text, int)                TO rl_backend;
GRANT EXECUTE ON FUNCTION api.site_intervention_creer(jsonb)               TO rl_backend;
GRANT EXECUTE ON FUNCTION api.site_intervention_statut(uuid, text, jsonb)  TO rl_backend;
