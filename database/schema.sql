-- =============================================================================
-- RURALINK — base de données SQLite (fichier database/ruralink.db)
-- Créée automatiquement au premier lancement (npm start). Aucune installation.
-- Pour repartir de zéro : arrêter le serveur et supprimer database/ruralink.db.
-- =============================================================================

-- Types d'aide (liste fixe)
CREATE TABLE IF NOT EXISTS type_intervention (
  code         TEXT PRIMARY KEY,
  libelle      TEXT NOT NULL,
  famille      TEXT NOT NULL,
  unite_defaut TEXT
);
INSERT OR REPLACE INTO type_intervention (code, libelle, famille, unite_defaut) VALUES
  ('panier_alimentaire',    'Paniers alimentaires',                'materielle',     'panier'),
  ('couvertures_chauffage', 'Couvertures / bois / chauffage',      'materielle',     'kit'),
  ('eau_potable',           'Distribution d''eau potable',         'materielle',     'litre'),
  ('caravane_medicale',     'Caravane médicale / soins',           'sanitaire',      'consultation'),
  ('medicaments',           'Médicaments',                         'sanitaire',      'boite'),
  ('fournitures_scolaires', 'Fournitures / soutien scolaire',      'education',      'kit'),
  ('transport_evacuation',  'Transport / évacuation',              'logistique',     'personne'),
  ('desenclavement_route',  'Désenclavement / réparation de piste','infrastructure', 'km'),
  ('vetements',             'Vêtements',                           'materielle',     'kit'),
  ('aide_financiere',       'Aide financière',                     'financiere',     'MAD');

-- Comptes (mot de passe haché par le serveur : jamais en clair)
CREATE TABLE IF NOT EXISTS utilisateur (
  utilisateur_id     TEXT PRIMARY KEY,
  email              TEXT NOT NULL UNIQUE COLLATE NOCASE,
  mot_de_passe_hash  TEXT NOT NULL,
  role_app           TEXT NOT NULL DEFAULT 'aidant' CHECK (role_app IN ('aidant','beneficiaire')),
  prenom             TEXT,
  nom                TEXT,
  profil             TEXT,
  organisation       TEXT,
  est_actif          INTEGER NOT NULL DEFAULT 1,
  email_verifie_le   TEXT,
  derniere_connexion TEXT,
  mdp_change_le      TEXT,
  cree_le            TEXT NOT NULL,
  maj_le             TEXT NOT NULL
);

-- Un compte = un acteur (aidant ou bénéficiaire) ; aucune donnée personnelle ici
CREATE TABLE IF NOT EXISTS acteur (
  acteur_id      TEXT PRIMARY KEY,
  utilisateur_id TEXT REFERENCES utilisateur(utilisateur_id) ON DELETE CASCADE,
  role_acteur    TEXT NOT NULL CHECK (role_acteur IN ('aidant','beneficiaire')),
  type_acteur    TEXT NOT NULL,
  nom_affiche    TEXT NOT NULL,
  organisation   TEXT,
  code_douar     TEXT,
  competences    TEXT NOT NULL DEFAULT '[]',   -- liste JSON de codes type_intervention
  cree_le        TEXT NOT NULL,
  maj_le         TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_acteur_utilisateur ON acteur (utilisateur_id);

-- Coordonnées : jamais envoyées aux aidants, au chatbot ni dans l'API publique
CREATE TABLE IF NOT EXISTS acteur_contact (
  acteur_id       TEXT PRIMARY KEY REFERENCES acteur(acteur_id) ON DELETE CASCADE,
  nom_complet     TEXT,
  telephone       TEXT,
  email           TEXT,
  adresse         TEXT,
  consentement    INTEGER NOT NULL DEFAULT 0,
  consentement_le TEXT
);

-- Sessions : seule l'empreinte SHA-256 du jeton est stockée
CREATE TABLE IF NOT EXISTS session (
  token_hash     TEXT PRIMARY KEY,
  utilisateur_id TEXT NOT NULL REFERENCES utilisateur(utilisateur_id) ON DELETE CASCADE,
  persistante    INTEGER NOT NULL DEFAULT 0,
  cree_le        TEXT NOT NULL,
  vu_le          TEXT NOT NULL,
  expire_le      TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_session_utilisateur ON session (utilisateur_id);

-- Codes à 6 chiffres (vérification du mail, mot de passe oublié)
CREATE TABLE IF NOT EXISTS code_email (
  code_id        TEXT PRIMARY KEY,
  utilisateur_id TEXT NOT NULL REFERENCES utilisateur(utilisateur_id) ON DELETE CASCADE,
  objet          TEXT NOT NULL CHECK (objet IN ('verification','reinitialisation')),
  code_hash      TEXT NOT NULL,
  essais         INTEGER NOT NULL DEFAULT 0,
  cree_le        TEXT NOT NULL,
  expire_le      TEXT NOT NULL,
  utilise_le     TEXT
);
CREATE INDEX IF NOT EXISTS ix_code_email ON code_email (utilisateur_id, objet, cree_le);

-- Besoins déclarés par les habitants / associations locales
CREATE TABLE IF NOT EXISTS demande_aide (
  demande_id             TEXT PRIMARY KEY,
  code_douar             TEXT NOT NULL,
  type_intervention_code TEXT NOT NULL REFERENCES type_intervention(code),
  description            TEXT,
  nb_personnes           INTEGER,
  urgence                INTEGER NOT NULL DEFAULT 3 CHECK (urgence BETWEEN 1 AND 5),
  unite                  TEXT,
  declarant_type         TEXT,
  statut                 TEXT NOT NULL DEFAULT 'ouverte'
                         CHECK (statut IN ('ouverte','en_relation','en_cours','satisfaite','annulee')),
  motif_retrait          TEXT,
  satisfaite_le          TEXT,
  cree_par               TEXT REFERENCES utilisateur(utilisateur_id),
  beneficiaire_id        TEXT REFERENCES acteur(acteur_id),
  cree_le                TEXT NOT NULL,
  maj_le                 TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_demande_douar ON demande_aide (code_douar, statut);
CREATE INDEX IF NOT EXISTS ix_demande_auteur ON demande_aide (cree_par);

-- Interventions planifiées / réalisées par les aidants
CREATE TABLE IF NOT EXISTS intervention (
  intervention_id        TEXT PRIMARY KEY,
  code_douar             TEXT NOT NULL,
  type_intervention_code TEXT NOT NULL REFERENCES type_intervention(code),
  responsable_id         TEXT REFERENCES acteur(acteur_id),
  titre                  TEXT,
  statut                 TEXT NOT NULL DEFAULT 'planifiee'
                         CHECK (statut IN ('planifiee','en_cours','realisee','annulee')),
  date_planifiee         TEXT,                -- AAAA-MM-JJ
  debut_reel             TEXT,
  fin_reelle             TEXT,
  nb_beneficiaires       INTEGER,
  quantite_livree        REAL,
  unite                  TEXT,
  cout_estime_mad        REAL,
  notes                  TEXT,
  motif_annulation       TEXT,
  demande_id             TEXT REFERENCES demande_aide(demande_id),
  cree_par_utilisateur   TEXT REFERENCES utilisateur(utilisateur_id),
  cree_le                TEXT NOT NULL,
  maj_le                 TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_intervention_douar ON intervention (code_douar);
CREATE INDEX IF NOT EXISTS ix_intervention_demande ON intervention (demande_id);

-- Journal : qui a changé quel statut, et quand
CREATE TABLE IF NOT EXISTS journal_statut (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  entite     TEXT NOT NULL,        -- 'intervention' | 'demande'
  entite_id  TEXT NOT NULL,
  ancien     TEXT,
  nouveau    TEXT NOT NULL,
  change_par TEXT,
  change_le  TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_journal_entite ON journal_statut (entite, entite_id, change_le);
