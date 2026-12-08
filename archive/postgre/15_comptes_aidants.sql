-- =============================================================================
-- RURALINK — 15 : comptes des aidants (espace « Interventions » du site)
--
-- Réutilise les tables prévues dans sql/04_app_operationnel.sql :
--   app.utilisateur     compte de connexion (mail + mot de passe haché)
--   app.acteur          l'aidant tel qu'il apparaît dans les interventions (sans données personnelles)
--   app.acteur_contact  téléphone, mail, adresse, consentement : protégé par RLS,
--                       jamais envoyé au chatbot ni au data warehouse
-- et ajoute :
--   app.session         sessions de connexion (seule l'empreinte SHA-256 du jeton est stockée)
--   app.code_email      codes à 6 chiffres envoyés par mail (vérification, mot de passe oublié)
--
-- Les mots de passe sont hachés par le serveur Node (scrypt, sel aléatoire) :
-- la base ne voit jamais un mot de passe en clair.
-- À exécuter après 14 :  psql -U postgres -d ruralink -f sql/15_comptes_aidants.sql
-- =============================================================================

ALTER TABLE app.utilisateur ADD COLUMN IF NOT EXISTS prenom              text;
ALTER TABLE app.utilisateur ADD COLUMN IF NOT EXISTS nom                 text;
ALTER TABLE app.utilisateur ADD COLUMN IF NOT EXISTS profil              text;
ALTER TABLE app.utilisateur ADD COLUMN IF NOT EXISTS organisation        text;
ALTER TABLE app.utilisateur ADD COLUMN IF NOT EXISTS email_verifie_le    timestamptz;
ALTER TABLE app.utilisateur ADD COLUMN IF NOT EXISTS derniere_connexion  timestamptz;
ALTER TABLE app.utilisateur ADD COLUMN IF NOT EXISTS mdp_change_le       timestamptz;

DO $$ BEGIN
  ALTER TABLE app.utilisateur ADD CONSTRAINT ck_utilisateur_profil CHECK (profil IS NULL OR profil IN
    ('etudiant','benevole','association','donateur','sante','enseignant','autorite_locale','entreprise','autre'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- un mail = un compte, sans tenir compte des majuscules
CREATE UNIQUE INDEX IF NOT EXISTS ux_utilisateur_email_min ON app.utilisateur (lower(email));

CREATE TABLE IF NOT EXISTS app.session (
    token_hash      bytea PRIMARY KEY,                 -- SHA-256 du jeton (le jeton lui-même n'est jamais stocké)
    utilisateur_id  uuid NOT NULL REFERENCES app.utilisateur(utilisateur_id) ON DELETE CASCADE,
    persistante     boolean NOT NULL DEFAULT false,    -- « rester connecté »
    cree_le         timestamptz NOT NULL DEFAULT now(),
    vu_le           timestamptz NOT NULL DEFAULT now(),
    expire_le       timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_session_utilisateur ON app.session (utilisateur_id);
CREATE INDEX IF NOT EXISTS ix_session_expire      ON app.session (expire_le);

CREATE TABLE IF NOT EXISTS app.code_email (
    code_id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    utilisateur_id  uuid NOT NULL REFERENCES app.utilisateur(utilisateur_id) ON DELETE CASCADE,
    objet           text NOT NULL CHECK (objet IN ('verification','reinitialisation')),
    code_hash       bytea NOT NULL,                    -- SHA-256 (utilisateur + code)
    essais          smallint NOT NULL DEFAULT 0,       -- 5 essais au plus
    cree_le         timestamptz NOT NULL DEFAULT now(),
    expire_le       timestamptz NOT NULL,              -- 15 minutes
    utilise_le      timestamptz
);
CREATE INDEX IF NOT EXISTS ix_code_email ON app.code_email (utilisateur_id, objet, cree_le DESC);

-- ménage : sessions expirées et vieux codes (appelé par le serveur toutes les heures)
CREATE OR REPLACE FUNCTION app.sp_nettoyer_auth() RETURNS void LANGUAGE sql AS $$
  DELETE FROM app.session    WHERE expire_le < now();
  DELETE FROM app.code_email WHERE cree_le < now() - interval '2 days';
$$;

-- Droits : seul le compte backend lit et écrit ces tables
REVOKE ALL ON app.session, app.code_email FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE, DELETE ON app.session, app.code_email TO rl_backend;
GRANT SELECT, INSERT, UPDATE ON app.utilisateur, app.acteur, app.acteur_contact TO rl_backend;
GRANT EXECUTE ON FUNCTION app.sp_nettoyer_auth() TO rl_backend;
