-- =============================================================================
-- RURALINK — 04 : Base opérationnelle de l'application (schéma app, OLTP)
-- Source de vérité des aidants, bénéficiaires, demandes, mises en relation,
-- signalements et interventions. Le DWH en est alimenté incrémentalement.
--
-- Contexte de session posé par le backend à chaque transaction :
--   SELECT set_config('app.utilisateur_id', '<uuid>', true);
--   SELECT set_config('app.role', 'coordinateur', true);
-- =============================================================================

CREATE OR REPLACE FUNCTION app.fn_utilisateur_courant() RETURNS uuid
LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('app.utilisateur_id', true), '')::uuid $$;

CREATE OR REPLACE FUNCTION app.fn_role_courant() RETURNS text
LANGUAGE sql STABLE AS $$ SELECT coalesce(nullif(current_setting('app.role', true), ''), 'anonyme') $$;

-- -----------------------------------------------------------------------------
-- Utilisateurs (comptes de connexion)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS app.utilisateur (
    utilisateur_id  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    email           text UNIQUE NOT NULL,
    mot_de_passe_hash text,                        -- géré par le backend (argon2/bcrypt)
    role_app        text NOT NULL CHECK (role_app IN ('admin','coordinateur','aidant','beneficiaire','observateur')),
    langue          text NOT NULL DEFAULT 'fr' CHECK (langue IN ('fr','ar','dar','en')),
    est_actif       boolean NOT NULL DEFAULT true,
    cree_le         timestamptz NOT NULL DEFAULT now(),
    maj_le          timestamptz NOT NULL DEFAULT now()
);

-- -----------------------------------------------------------------------------
-- Acteurs : ceux qui aident ET ceux qui ont besoin d'aide (sans PII)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS app.acteur (
    acteur_id       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    utilisateur_id  uuid REFERENCES app.utilisateur(utilisateur_id) ON DELETE SET NULL,
    role_acteur     text NOT NULL CHECK (role_acteur IN ('aidant','beneficiaire')),
    type_acteur     text NOT NULL CHECK (type_acteur IN (
                      'donateur','benevole','association','equipe_terrain','autorite_locale','entreprise',
                      'foyer','communaute_douar','etablissement')),
    nom_affiche     text NOT NULL,                 -- pseudo / nom d'organisation
    organisation    text,
    code_douar      text REFERENCES ref.douar(code_douar),
    code_commune    text,
    lat             numeric(9,6),                  -- position déclarée / dernière position connue
    lng             numeric(9,6),
    geom            geography(Point,4326)
                    GENERATED ALWAYS AS (CASE WHEN lat IS NOT NULL
                      THEN ST_SetSRID(ST_MakePoint(lng,lat),4326)::geography END) STORED,
    rayon_action_km numeric(6,1) DEFAULT 30 CHECK (rayon_action_km > 0),
    competences     text[] NOT NULL DEFAULT '{}',  -- codes ref.type_intervention
    capacites       jsonb  NOT NULL DEFAULT '{}',  -- {"vehicule_4x4":true,"places":6}
    nb_personnes    integer,                       -- pour un foyer bénéficiaire
    est_disponible  boolean NOT NULL DEFAULT true,
    est_verifie     boolean NOT NULL DEFAULT false,
    est_actif       boolean NOT NULL DEFAULT true,
    cree_le         timestamptz NOT NULL DEFAULT now(),
    maj_le          timestamptz NOT NULL DEFAULT now(),
    CHECK ((lat IS NULL) = (lng IS NULL))
);
CREATE INDEX IF NOT EXISTS ix_acteur_geom ON app.acteur USING gist (geom);
CREATE INDEX IF NOT EXISTS ix_acteur_role ON app.acteur (role_acteur, est_actif, est_disponible);
CREATE INDEX IF NOT EXISTS ix_acteur_maj  ON app.acteur (maj_le);

-- Données personnelles séparées (téléphone, adresse, vulnérabilités) :
-- accès restreint par RLS, jamais exposées au chatbot ni au DWH.
CREATE TABLE IF NOT EXISTS app.acteur_contact (
    acteur_id       uuid PRIMARY KEY REFERENCES app.acteur(acteur_id) ON DELETE CASCADE,
    nom_complet     text,
    telephone       text,
    email           text,
    adresse         text,
    vulnerabilites  text[],                        -- donnée sensible (loi 09-08 / CNDP)
    consentement    boolean NOT NULL DEFAULT false,
    consentement_le timestamptz,
    maj_le          timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE app.acteur_contact ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS p_contact_lecture ON app.acteur_contact;
CREATE POLICY p_contact_lecture ON app.acteur_contact
  USING ( app.fn_role_courant() IN ('admin','coordinateur')
          OR acteur_id IN (SELECT acteur_id FROM app.acteur WHERE utilisateur_id = app.fn_utilisateur_courant()) );

-- -----------------------------------------------------------------------------
-- Offres d'aide (ce qu'un aidant propose)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS app.offre_aide (
    offre_id        uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    acteur_id       uuid NOT NULL REFERENCES app.acteur(acteur_id) ON DELETE CASCADE,
    type_intervention_code text NOT NULL REFERENCES ref.type_intervention(code),
    description     text,
    quantite        numeric(12,2),
    unite           text,
    rayon_km        numeric(6,1),
    disponible_du   date NOT NULL DEFAULT current_date,
    disponible_au   date,
    statut          text NOT NULL DEFAULT 'active' CHECK (statut IN ('active','epuisee','retiree')),
    cree_le         timestamptz NOT NULL DEFAULT now(),
    maj_le          timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ix_offre_type ON app.offre_aide (type_intervention_code) WHERE statut = 'active';

-- -----------------------------------------------------------------------------
-- Signalements (créés par le ML, le terrain, un coordinateur ou via le chatbot)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS app.signalement (
    signalement_id  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    code_douar      text NOT NULL REFERENCES ref.douar(code_douar),
    type_signalement_code text NOT NULL REFERENCES ref.type_signalement(code),
    niveau_risque_code text REFERENCES ref.niveau_risque(code),
    origine         text NOT NULL CHECK (origine IN ('ml','terrain','coordinateur','chatbot','beneficiaire')),
    prediction_sk   bigint,                        -- lien vers dwh.fait_prediction_risque
    score_risque    numeric(5,4),
    description     text,
    statut          text NOT NULL DEFAULT 'ouvert',
    lat             numeric(9,6),
    lng             numeric(9,6),
    cree_par        uuid REFERENCES app.utilisateur(utilisateur_id),
    cree_le         timestamptz NOT NULL DEFAULT now(),
    maj_le          timestamptz NOT NULL DEFAULT now(),
    confirme_le     timestamptz,
    resolu_le       timestamptz,
    CHECK (statut IN ('ouvert','confirme','en_traitement','resolu','faux_positif','resolu_auto'))  -- transitions : ref.transition_statut
);
CREATE INDEX IF NOT EXISTS ix_sig_douar  ON app.signalement (code_douar, statut);
CREATE INDEX IF NOT EXISTS ix_sig_maj    ON app.signalement (maj_le);
-- Un seul signalement ML ouvert par douar et par type (idempotence du ML)
CREATE UNIQUE INDEX IF NOT EXISTS ux_sig_ml_ouvert ON app.signalement (code_douar, type_signalement_code)
  WHERE origine = 'ml' AND statut IN ('ouvert','confirme','en_traitement');

-- -----------------------------------------------------------------------------
-- Demandes d'aide (besoins)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS app.demande_aide (
    demande_id      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    code_douar      text NOT NULL REFERENCES ref.douar(code_douar),
    beneficiaire_id uuid REFERENCES app.acteur(acteur_id),
    signalement_id  uuid REFERENCES app.signalement(signalement_id),
    type_intervention_code text NOT NULL REFERENCES ref.type_intervention(code),
    description     text,
    nb_personnes    integer CHECK (nb_personnes > 0),
    quantite        numeric(12,2),
    unite           text,
    urgence         smallint NOT NULL DEFAULT 3 CHECK (urgence BETWEEN 1 AND 5),
    statut          text NOT NULL DEFAULT 'ouverte',
    lat             numeric(9,6),
    lng             numeric(9,6),
    cree_par        uuid REFERENCES app.utilisateur(utilisateur_id),
    cree_le         timestamptz NOT NULL DEFAULT now(),
    maj_le          timestamptz NOT NULL DEFAULT now(),
    satisfaite_le   timestamptz,
    CHECK (statut IN ('ouverte','en_relation','en_cours','satisfaite','annulee'))  -- transitions : ref.transition_statut
);
CREATE INDEX IF NOT EXISTS ix_dem_douar ON app.demande_aide (code_douar, statut);
CREATE INDEX IF NOT EXISTS ix_dem_maj   ON app.demande_aide (maj_le);

-- -----------------------------------------------------------------------------
-- Mises en relation (demande <-> aidant)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS app.mise_en_relation (
    mise_en_relation_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    demande_id      uuid NOT NULL REFERENCES app.demande_aide(demande_id) ON DELETE CASCADE,
    acteur_id       uuid NOT NULL REFERENCES app.acteur(acteur_id),
    offre_id        uuid REFERENCES app.offre_aide(offre_id),
    score_matching  numeric(5,4),
    distance_km     numeric(7,2),
    propose_par     text NOT NULL DEFAULT 'algo' CHECK (propose_par IN ('algo','coordinateur','chatbot','aidant')),
    statut          text NOT NULL DEFAULT 'proposee',
    cree_le         timestamptz NOT NULL DEFAULT now(),
    repondu_le      timestamptz,
    maj_le          timestamptz NOT NULL DEFAULT now(),
    UNIQUE (demande_id, acteur_id),
    CHECK (statut IN ('proposee','acceptee','refusee','expiree','annulee'))  -- transitions : ref.transition_statut
);

-- -----------------------------------------------------------------------------
-- Interventions (suivi complet)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS app.intervention (
    intervention_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    code_douar      text NOT NULL REFERENCES ref.douar(code_douar),
    demande_id      uuid REFERENCES app.demande_aide(demande_id),
    signalement_id  uuid REFERENCES app.signalement(signalement_id),
    mise_en_relation_id uuid REFERENCES app.mise_en_relation(mise_en_relation_id),
    type_intervention_code text NOT NULL REFERENCES ref.type_intervention(code),
    responsable_id  uuid REFERENCES app.acteur(acteur_id),
    statut          text NOT NULL DEFAULT 'planifiee',
    titre           text NOT NULL,
    date_planifiee  timestamptz,
    debut_reel      timestamptz,
    fin_reelle      timestamptz,
    nb_beneficiaires integer,
    quantite_livree numeric(12,2),
    unite           text,
    cout_estime_mad numeric(12,2),
    notes           text,
    motif_annulation text,
    lat             numeric(9,6),                  -- lieu exact (sinon position du douar)
    lng             numeric(9,6),
    geom            geography(Point,4326)
                    GENERATED ALWAYS AS (CASE WHEN lat IS NOT NULL
                      THEN ST_SetSRID(ST_MakePoint(lng,lat),4326)::geography END) STORED,
    cree_par        uuid REFERENCES app.utilisateur(utilisateur_id),
    cree_le         timestamptz NOT NULL DEFAULT now(),
    maj_le          timestamptz NOT NULL DEFAULT now(),
    CHECK (statut IN ('planifiee','en_cours','realisee','annulee')),  -- transitions : ref.transition_statut
    CHECK (fin_reelle IS NULL OR debut_reel IS NULL OR fin_reelle >= debut_reel),
    CHECK (statut <> 'annulee' OR motif_annulation IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS ix_int_douar  ON app.intervention (code_douar, statut);
CREATE INDEX IF NOT EXISTS ix_int_maj    ON app.intervention (maj_le);
CREATE INDEX IF NOT EXISTS ix_int_geom   ON app.intervention USING gist (geom);

CREATE TABLE IF NOT EXISTS app.intervention_participant (
    intervention_id uuid NOT NULL REFERENCES app.intervention(intervention_id) ON DELETE CASCADE,
    acteur_id       uuid NOT NULL REFERENCES app.acteur(acteur_id),
    role            text NOT NULL DEFAULT 'benevole'
                    CHECK (role IN ('responsable','benevole','donateur','chauffeur','soignant','logisticien')),
    ajoute_le       timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (intervention_id, acteur_id)
);

CREATE TABLE IF NOT EXISTS app.intervention_preuve (
    preuve_id       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    intervention_id uuid NOT NULL REFERENCES app.intervention(intervention_id) ON DELETE CASCADE,
    type_preuve     text NOT NULL CHECK (type_preuve IN ('photo','document','signature','gps','note')),
    url_fichier     text,                          -- stockage objet (S3/GCS), pas de binaire en base
    note            text,
    lat             numeric(9,6),
    lng             numeric(9,6),
    horodatage      timestamptz NOT NULL DEFAULT now(),
    ajoute_par      uuid REFERENCES app.utilisateur(utilisateur_id)
);

-- Journal de tous les changements de statut (alimenté par trigger)
CREATE TABLE IF NOT EXISTS app.journal_statut (
    id          bigserial PRIMARY KEY,
    entite      text NOT NULL,
    entite_id   uuid NOT NULL,
    ancien      text,
    nouveau     text NOT NULL,
    change_par  uuid,
    change_le   timestamptz NOT NULL DEFAULT now(),
    commentaire text
);
CREATE INDEX IF NOT EXISTS ix_journal_entite ON app.journal_statut (entite, entite_id, change_le);

-- =============================================================================
-- Triggers
-- =============================================================================
CREATE OR REPLACE FUNCTION app.trg_maj_le() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN NEW.maj_le := now(); RETURN NEW; END $$;

-- Validation des transitions + horodatages automatiques + journal
CREATE OR REPLACE FUNCTION app.trg_statut() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  v_entite text := TG_ARGV[0];
  v_id     uuid;
BEGIN
  -- clé primaire générique (NEW.xxx_id dépend de la table)
  v_id := (to_jsonb(NEW) ->> (CASE v_entite WHEN 'demande' THEN 'demande_id'
                                            ELSE v_entite || '_id' END))::uuid;

  IF TG_OP = 'UPDATE' AND NEW.statut IS DISTINCT FROM OLD.statut THEN
    IF NOT EXISTS (SELECT 1 FROM ref.transition_statut
                    WHERE entite = v_entite AND de = OLD.statut AND vers = NEW.statut) THEN
      RAISE EXCEPTION 'Transition de statut interdite pour % : % -> %', v_entite, OLD.statut, NEW.statut
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;

  IF TG_OP = 'INSERT' OR NEW.statut IS DISTINCT FROM OLD.statut THEN
    INSERT INTO app.journal_statut (entite, entite_id, ancien, nouveau, change_par)
    VALUES (v_entite, v_id, CASE WHEN TG_OP = 'UPDATE' THEN OLD.statut END, NEW.statut,
            app.fn_utilisateur_courant());
  END IF;
  RETURN NEW;
END $$;

-- Horodatages métier automatiques (BEFORE)
CREATE OR REPLACE FUNCTION app.trg_intervention_dates() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.statut = 'en_cours' AND NEW.debut_reel IS NULL THEN NEW.debut_reel := now(); END IF;
  IF NEW.statut = 'realisee' THEN
    NEW.debut_reel := coalesce(NEW.debut_reel, NEW.date_planifiee, now());
    NEW.fin_reelle := coalesce(NEW.fin_reelle, now());
  END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION app.trg_signalement_dates() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.statut = 'confirme' AND NEW.confirme_le IS NULL THEN NEW.confirme_le := now(); END IF;
  IF NEW.statut IN ('resolu','faux_positif','resolu_auto') AND NEW.resolu_le IS NULL THEN NEW.resolu_le := now(); END IF;
  RETURN NEW;
END $$;

-- Propagation : intervention réalisée -> demande satisfaite ; démarrée -> demande en cours
CREATE OR REPLACE FUNCTION app.trg_intervention_propagation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.demande_id IS NOT NULL AND (TG_OP = 'INSERT' OR NEW.statut IS DISTINCT FROM OLD.statut) THEN
    IF NEW.statut IN ('planifiee','en_cours') THEN
      UPDATE app.demande_aide SET statut = 'en_cours'
       WHERE demande_id = NEW.demande_id AND statut IN ('ouverte','en_relation');
    ELSIF NEW.statut = 'realisee' THEN
      UPDATE app.demande_aide SET statut = 'satisfaite', satisfaite_le = coalesce(satisfaite_le, now())
       WHERE demande_id = NEW.demande_id AND statut IN ('ouverte','en_relation','en_cours');
    END IF;
  END IF;
  IF NEW.signalement_id IS NOT NULL AND NEW.statut IN ('planifiee','en_cours') THEN
    UPDATE app.signalement SET statut = 'en_traitement'
     WHERE signalement_id = NEW.signalement_id AND statut IN ('ouvert','confirme');
  END IF;
  RETURN NULL;
END $$;

-- Mise en relation acceptée -> demande « en_relation »
CREATE OR REPLACE FUNCTION app.trg_mer_propagation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.statut = 'acceptee' AND (TG_OP = 'INSERT' OR OLD.statut <> 'acceptee') THEN
    NEW.repondu_le := coalesce(NEW.repondu_le, now());
    UPDATE app.demande_aide SET statut = 'en_relation'
     WHERE demande_id = NEW.demande_id AND statut = 'ouverte';
  ELSIF NEW.statut IN ('refusee') AND NEW.repondu_le IS NULL THEN
    NEW.repondu_le := now();
  END IF;
  RETURN NEW;
END $$;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['utilisateur','acteur','acteur_contact','offre_aide','signalement',
                           'demande_aide','mise_en_relation','intervention'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS t_maj_le ON app.%I', t);
    EXECUTE format('CREATE TRIGGER t_maj_le BEFORE UPDATE ON app.%I FOR EACH ROW EXECUTE FUNCTION app.trg_maj_le()', t);
  END LOOP;
END $$;

DROP TRIGGER IF EXISTS t_statut ON app.intervention;
CREATE TRIGGER t_statut BEFORE INSERT OR UPDATE OF statut ON app.intervention
  FOR EACH ROW EXECUTE FUNCTION app.trg_statut('intervention');
DROP TRIGGER IF EXISTS t_dates ON app.intervention;
CREATE TRIGGER t_dates BEFORE INSERT OR UPDATE ON app.intervention
  FOR EACH ROW EXECUTE FUNCTION app.trg_intervention_dates();
DROP TRIGGER IF EXISTS t_propagation ON app.intervention;
CREATE TRIGGER t_propagation AFTER INSERT OR UPDATE OF statut ON app.intervention
  FOR EACH ROW EXECUTE FUNCTION app.trg_intervention_propagation();

DROP TRIGGER IF EXISTS t_statut ON app.demande_aide;
CREATE TRIGGER t_statut BEFORE INSERT OR UPDATE OF statut ON app.demande_aide
  FOR EACH ROW EXECUTE FUNCTION app.trg_statut('demande');

DROP TRIGGER IF EXISTS t_statut ON app.signalement;
CREATE TRIGGER t_statut BEFORE INSERT OR UPDATE OF statut ON app.signalement
  FOR EACH ROW EXECUTE FUNCTION app.trg_statut('signalement');
DROP TRIGGER IF EXISTS t_dates ON app.signalement;
CREATE TRIGGER t_dates BEFORE INSERT OR UPDATE ON app.signalement
  FOR EACH ROW EXECUTE FUNCTION app.trg_signalement_dates();

DROP TRIGGER IF EXISTS t_statut ON app.mise_en_relation;
CREATE TRIGGER t_statut BEFORE INSERT OR UPDATE OF statut ON app.mise_en_relation
  FOR EACH ROW EXECUTE FUNCTION app.trg_statut('mise_en_relation');
DROP TRIGGER IF EXISTS t_propagation ON app.mise_en_relation;
CREATE TRIGGER t_propagation BEFORE INSERT OR UPDATE OF statut ON app.mise_en_relation
  FOR EACH ROW EXECUTE FUNCTION app.trg_mer_propagation();
