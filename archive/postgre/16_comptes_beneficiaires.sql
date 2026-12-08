-- =============================================================================
-- RURALINK — 16 : comptes des personnes qui ont besoin d'aide (page « Besoin d'aide »)
--
-- Deux sortes de comptes (app.utilisateur.role_app) :
--   aidant        espace « Interventions » (prendre en charge, planifier, suivre)
--   beneficiaire  page « Besoin d'aide » (déclarer un besoin, suivre « Mes besoins »)
-- Le bénéficiaire a un app.acteur (role_acteur = 'beneficiaire') rattaché à son douar ;
-- ses coordonnées restent dans app.acteur_contact (RLS), jamais montrées aux aidants.
--
-- Une déclaration de besoin exige maintenant un compte connecté :
--   app.demande_aide.cree_par       = le compte qui déclare
--   app.demande_aide.beneficiaire_id = son acteur bénéficiaire (s'il en a un)
-- À exécuter après 15 :  psql -U postgres -d ruralink -f data/sql/16_comptes_beneficiaires.sql
-- =============================================================================

-- profils possibles : ceux des aidants (15) + ceux des personnes qui déclarent un besoin
ALTER TABLE app.utilisateur DROP CONSTRAINT IF EXISTS ck_utilisateur_profil;
ALTER TABLE app.utilisateur ADD CONSTRAINT ck_utilisateur_profil CHECK (profil IS NULL OR profil IN
  ('etudiant','benevole','association','donateur','sante','enseignant','autorite_locale','entreprise','autre',
   'habitant','chef_douar','association_locale','enseignant_sante'));

-- Déclaration : le compte vient du serveur (clé « _utilisateur »), jamais du navigateur
CREATE OR REPLACE FUNCTION api.site_demande_creer(p jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_douar text := btrim(coalesce(p->>'douar', ''));
  v_type  text := btrim(coalesce(p->>'type', ''));
  v_urg   int  := coalesce(round(api.fn_num(p->'urgence'))::int, 3);
  v_decl  text := coalesce(nullif(p->>'declarant', ''), 'habitant');
  v_nb    int  := round(api.fn_num(p->'nb_pers'))::int;
  v_user  uuid := CASE WHEN coalesce(p->>'_utilisateur', '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                       THEN (p->>'_utilisateur')::uuid END;
  v_benef uuid;
  v_prof  text;
  v_id    uuid;
BEGIN
  IF v_user IS NULL THEN
    RAISE EXCEPTION 'Connectez-vous pour déclarer un besoin.' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM ref.douar WHERE code_douar = v_douar) THEN
    RAISE EXCEPTION 'Douar inconnu : %', v_douar USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM ref.type_intervention WHERE code = v_type) THEN
    RAISE EXCEPTION 'Type de besoin inconnu : %', v_type USING ERRCODE = '22023';
  END IF;

  -- le déclarant d'un compte bénéficiaire est son propre profil
  SELECT u.profil INTO v_prof FROM app.utilisateur u WHERE u.utilisateur_id = v_user;
  IF v_prof IN ('habitant','chef_douar','association_locale','enseignant_sante','autorite_locale') THEN
    v_decl := v_prof;
  END IF;
  IF v_decl NOT IN ('habitant','chef_douar','association_locale','enseignant_sante','autorite_locale') THEN
    v_decl := 'habitant';
  END IF;
  SELECT acteur_id INTO v_benef FROM app.acteur
   WHERE utilisateur_id = v_user AND role_acteur = 'beneficiaire'
   ORDER BY cree_le LIMIT 1;

  -- anti-doublon : même douar, même type, déjà en attente depuis moins de 24 h
  IF EXISTS (SELECT 1 FROM app.demande_aide
              WHERE code_douar = v_douar AND type_intervention_code = v_type
                AND statut IN ('ouverte','en_relation') AND cree_le > now() - interval '24 hours') THEN
    RAISE EXCEPTION 'Ce besoin est déjà déclaré pour ce douar depuis moins de 24 h.' USING ERRCODE = '22023';
  END IF;
  -- au plus 10 déclarations par compte et par jour
  IF (SELECT count(*) FROM app.demande_aide WHERE cree_par = v_user AND cree_le > now() - interval '24 hours') >= 10 THEN
    RAISE EXCEPTION 'Limite atteinte : 10 déclarations par jour.' USING ERRCODE = '22023';
  END IF;

  INSERT INTO app.demande_aide (code_douar, type_intervention_code, description, nb_personnes,
                                urgence, unite, declarant_type, cree_par, beneficiaire_id)
  VALUES (v_douar, v_type,
          nullif(left(btrim(coalesce(p->>'description', '')), 600), ''),
          CASE WHEN v_nb > 0 THEN least(v_nb, 100000) END,
          least(greatest(v_urg, 1), 5),
          (SELECT unite_defaut FROM ref.type_intervention WHERE code = v_type),
          v_decl, v_user, v_benef)
  RETURNING demande_id INTO v_id;

  RETURN api.site_demande_json(v_id);
END $$;

-- « Mes besoins » : les besoins déclarés par ce compte, avec l'aidant qui s'en occupe
CREATE OR REPLACE FUNCTION api.site_mes_demandes(p_user uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT coalesce(jsonb_agg(
           api.site_demande_json(d.demande_id) || jsonb_build_object(
             'aidant', (SELECT a.nom_affiche FROM app.intervention i
                          JOIN app.acteur a ON a.acteur_id = i.responsable_id
                         WHERE i.demande_id = d.demande_id AND i.statut <> 'annulee'
                         ORDER BY i.cree_le DESC LIMIT 1),
             'date_prevue', (SELECT to_char(i.date_planifiee AT TIME ZONE 'Africa/Casablanca', 'YYYY-MM-DD')
                               FROM app.intervention i
                              WHERE i.demande_id = d.demande_id AND i.statut <> 'annulee'
                              ORDER BY i.cree_le DESC LIMIT 1))
           ORDER BY d.cree_le DESC), '[]'::jsonb)
  FROM app.demande_aide d
  WHERE d.cree_par = p_user
$$;

-- Le déclarant peut retirer son propre besoin tant qu'il est en attente
CREATE OR REPLACE FUNCTION api.site_demande_est_a(p_id uuid, p_user uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM app.demande_aide WHERE demande_id = p_id AND cree_par = p_user)
$$;

REVOKE ALL ON FUNCTION api.site_mes_demandes(uuid)        FROM PUBLIC;
REVOKE ALL ON FUNCTION api.site_demande_est_a(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION api.site_mes_demandes(uuid)        TO rl_backend;
GRANT EXECUTE ON FUNCTION api.site_demande_est_a(uuid, uuid) TO rl_backend;
