-- =============================================================================
-- RURALINK — 14 : besoins déclarés (côté des personnes qui ont besoin d'aide)
--
-- Onglet « Interventions » du site, bloc « Déclarer un besoin » :
--     GET   /api/demandes                 -> api.site_demandes()
--     POST  /api/demandes                 -> api.site_demande_creer(jsonb)
--     PATCH /api/demandes/:id/retirer     -> api.site_demande_retirer(uuid, text)
-- Table utilisée : app.demande_aide (sql/04_app_operationnel.sql).
--
-- Cycle de vie (automatique, triggers existants + 13_interventions_site.sql) :
--   ouverte (en attente) -> en_cours dès qu'un aidant planifie une intervention liée
--   en_cours -> satisfaite quand l'intervention est réalisée
--   en_cours -> ouverte si l'intervention est annulée
--   ouverte -> annulee (« retiré ») avec un motif
--
-- Données personnelles (loi 09-08) : aucun nom ni téléphone n'est demandé ; seul le
-- type de déclarant est enregistré. La description est limitée à 600 caractères.
-- À exécuter après 13 :  psql -U postgres -d ruralink -f sql/14_besoins_site.sql
-- =============================================================================

ALTER TABLE app.demande_aide ADD COLUMN IF NOT EXISTS declarant_type text;
ALTER TABLE app.demande_aide ADD COLUMN IF NOT EXISTS motif_retrait  text;
DO $$ BEGIN
  ALTER TABLE app.demande_aide ADD CONSTRAINT ck_dem_declarant CHECK (declarant_type IS NULL OR declarant_type IN
    ('habitant','chef_douar','association_locale','enseignant_sante','autorite_locale'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- Un besoin au format du site
CREATE OR REPLACE FUNCTION api.site_demande_json(p_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT jsonb_build_object(
           'id',            d.demande_id,
           'douar',         d.code_douar,
           'type',          d.type_intervention_code,
           'description',   d.description,
           'nb_pers',       d.nb_personnes,
           'urgence',       d.urgence,
           'declarant',     d.declarant_type,
           'statut',        d.statut,
           'motif',         d.motif_retrait,
           'cree_le',       d.cree_le,
           'maj_le',        d.maj_le,
           'satisfaite_le', d.satisfaite_le,
           'hist', coalesce((
              SELECT jsonb_agg(jsonb_build_object('de', j.ancien, 'vers', j.nouveau, 'le', j.change_le)
                               ORDER BY j.change_le, j.id)
              FROM app.journal_statut j
              WHERE j.entite = 'demande' AND j.entite_id = d.demande_id), '[]'::jsonb))
  FROM app.demande_aide d
  WHERE d.demande_id = p_id
$$;

-- Liste : besoins en attente ou en cours, plus les besoins clos des 90 derniers jours
CREATE OR REPLACE FUNCTION api.site_demandes(p_limite int DEFAULT 2000) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp SET statement_timeout = '5s' AS $$
  SELECT coalesce(jsonb_agg(api.site_demande_json(x.demande_id) ORDER BY x.maj_le DESC), '[]'::jsonb)
  FROM (SELECT demande_id, maj_le
        FROM app.demande_aide
        WHERE statut IN ('ouverte','en_relation','en_cours') OR maj_le > now() - interval '90 days'
        ORDER BY maj_le DESC
        LIMIT least(greatest(coalesce(p_limite, 2000), 1), 5000)) x
$$;

-- Déclaration. p = {douar, type, urgence 1..5, nb_pers, declarant, description}
CREATE OR REPLACE FUNCTION api.site_demande_creer(p jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_douar text := btrim(coalesce(p->>'douar', ''));
  v_type  text := btrim(coalesce(p->>'type', ''));
  v_urg   int  := coalesce(round(api.fn_num(p->'urgence'))::int, 3);
  v_decl  text := coalesce(nullif(p->>'declarant', ''), 'habitant');
  v_nb    int  := round(api.fn_num(p->'nb_pers'))::int;
  v_id    uuid;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM ref.douar WHERE code_douar = v_douar) THEN
    RAISE EXCEPTION 'Douar inconnu : %', v_douar USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM ref.type_intervention WHERE code = v_type) THEN
    RAISE EXCEPTION 'Type de besoin inconnu : %', v_type USING ERRCODE = '22023';
  END IF;
  IF v_decl NOT IN ('habitant','chef_douar','association_locale','enseignant_sante','autorite_locale') THEN
    v_decl := 'habitant';
  END IF;
  -- anti-doublon : même douar, même type, déjà en attente depuis moins de 24 h
  IF EXISTS (SELECT 1 FROM app.demande_aide
              WHERE code_douar = v_douar AND type_intervention_code = v_type
                AND statut IN ('ouverte','en_relation') AND cree_le > now() - interval '24 hours') THEN
    RAISE EXCEPTION 'Ce besoin est déjà déclaré pour ce douar depuis moins de 24 h.' USING ERRCODE = '22023';
  END IF;

  INSERT INTO app.demande_aide (code_douar, type_intervention_code, description, nb_personnes,
                                urgence, unite, declarant_type)
  VALUES (v_douar, v_type,
          nullif(left(btrim(coalesce(p->>'description', '')), 600), ''),
          CASE WHEN v_nb > 0 THEN least(v_nb, 100000) END,
          least(greatest(v_urg, 1), 5),
          (SELECT unite_defaut FROM ref.type_intervention WHERE code = v_type),
          v_decl)
  RETURNING demande_id INTO v_id;

  RETURN api.site_demande_json(v_id);
END $$;

-- Retrait d'un besoin encore en attente (doublon, besoin couvert autrement…)
CREATE OR REPLACE FUNCTION api.site_demande_retirer(p_id uuid, p_motif text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF coalesce(btrim(p_motif), '') = '' THEN
    RAISE EXCEPTION 'Indiquez pourquoi le besoin est retiré.' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM app.demande_aide WHERE demande_id = p_id) THEN
    RAISE EXCEPTION 'Besoin introuvable.' USING ERRCODE = 'P0002';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM app.demande_aide WHERE demande_id = p_id AND statut IN ('ouverte','en_relation')) THEN
    RAISE EXCEPTION 'Ce besoin est déjà pris en charge : annulez d''abord l''intervention.' USING ERRCODE = '23514';
  END IF;
  UPDATE app.demande_aide
     SET statut = 'annulee', motif_retrait = left(btrim(p_motif), 300)
   WHERE demande_id = p_id;
  RETURN api.site_demande_json(p_id);
END $$;

REVOKE ALL ON FUNCTION api.site_demande_json(uuid)          FROM PUBLIC;
REVOKE ALL ON FUNCTION api.site_demandes(int)               FROM PUBLIC;
REVOKE ALL ON FUNCTION api.site_demande_creer(jsonb)        FROM PUBLIC;
REVOKE ALL ON FUNCTION api.site_demande_retirer(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION api.site_demande_json(uuid)          TO rl_backend;
GRANT EXECUTE ON FUNCTION api.site_demandes(int)               TO rl_backend;
GRANT EXECUTE ON FUNCTION api.site_demande_creer(jsonb)        TO rl_backend;
GRANT EXECUTE ON FUNCTION api.site_demande_retirer(uuid, text) TO rl_backend;
