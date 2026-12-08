-- =============================================================================
-- RURALINK DWH — 01 : meta (batches, paramètres), staging (brut), ref (référentiels)
-- =============================================================================

-- =============================================================================
-- META
-- =============================================================================
CREATE TABLE IF NOT EXISTS meta.batch (
    batch_id      bigserial PRIMARY KEY,
    source_code   text        NOT NULL,              -- ex. 'population_douars'
    fichier       text,
    fichier_sha256 text,                             -- empreinte => idempotence
    nb_lignes     integer,
    statut        text        NOT NULL DEFAULT 'en_cours'
                  CHECK (statut IN ('en_cours','stage','integre','echec','ignore')),
    message       text,
    demarre_le    timestamptz NOT NULL DEFAULT now(),
    termine_le    timestamptz
);
-- Un même fichier (même contenu) n'est intégré qu'une seule fois par source
CREATE UNIQUE INDEX IF NOT EXISTS ux_batch_source_sha
    ON meta.batch (source_code, fichier_sha256)
    WHERE statut IN ('stage','integre');
CREATE INDEX IF NOT EXISTS ix_batch_source ON meta.batch (source_code, batch_id DESC);

-- Watermarks pour la synchronisation incrémentale app -> dwh
CREATE TABLE IF NOT EXISTS meta.watermark (
    cle          text PRIMARY KEY,
    valeur_ts    timestamptz NOT NULL DEFAULT '1970-01-01',
    valeur_id    bigint      NOT NULL DEFAULT 0,
    maj_le       timestamptz NOT NULL DEFAULT now()
);

-- Paramètres métier modifiables sans redéploiement
CREATE TABLE IF NOT EXISTS meta.parametre (
    cle         text PRIMARY KEY,
    valeur      text NOT NULL,
    description text
);
INSERT INTO meta.parametre (cle, valeur, description) VALUES
 ('chefchaouen_lat',            '35.1688',  'Latitude de référence : ville de Chefchaouen'),
 ('chefchaouen_lng',            '-5.2636',  'Longitude de référence : ville de Chefchaouen'),
 ('perimetre_cible_km',         '40',       'Rayon (km) du périmètre "douars proches de Chefchaouen"'),
 ('geocodage_rayon_commune_km', '30',       'Rayon max autour du centroïde de commune pour accepter un match OSM'),
 ('geocodage_seuil_trgm',       '0.55',     'Seuil de similarité trigram pour le géocodage flou'),
 ('signalement_niveau_min',     'eleve',    'Niveau ML à partir duquel un signalement est créé automatiquement'),
 ('facteur_detour_route',       '1.35',     'Facteur vol d''oiseau -> distance routière estimée')
ON CONFLICT (cle) DO NOTHING;

CREATE OR REPLACE FUNCTION meta.param(p_cle text) RETURNS text
LANGUAGE sql STABLE AS $$ SELECT valeur FROM meta.parametre WHERE cle = p_cle $$;

CREATE OR REPLACE FUNCTION meta.param_num(p_cle text) RETURNS numeric
LANGUAGE sql STABLE AS $$ SELECT valeur::numeric FROM meta.parametre WHERE cle = p_cle $$;

-- Journal des étapes du pipeline
CREATE TABLE IF NOT EXISTS meta.journal_pipeline (
    id          bigserial PRIMARY KEY,
    etape       text NOT NULL,
    batch_id    bigint,
    nb_lignes   integer,
    duree_ms    integer,
    statut      text NOT NULL DEFAULT 'ok',
    message     text,
    cree_le     timestamptz NOT NULL DEFAULT now()
);

CREATE OR REPLACE FUNCTION meta.log(p_etape text, p_batch bigint, p_nb integer,
                                    p_debut timestamptz, p_message text DEFAULT NULL)
RETURNS void LANGUAGE sql AS $$
  INSERT INTO meta.journal_pipeline (etape, batch_id, nb_lignes, duree_ms, message)
  VALUES (p_etape, p_batch, p_nb,
          (extract(epoch FROM clock_timestamp() - p_debut) * 1000)::int, p_message);
$$;

-- Démarre un batch. Renvoie NULL si ce fichier (même sha256) a déjà été chargé
-- => relancer le pipeline sur les mêmes fichiers ne fait RIEN (idempotence).
CREATE OR REPLACE FUNCTION meta.fn_batch_demarrer(p_source text, p_fichier text,
                                                  p_sha text, p_forcer boolean DEFAULT false)
RETURNS bigint LANGUAGE plpgsql AS $$
DECLARE v_id bigint;
BEGIN
  IF NOT p_forcer AND EXISTS (SELECT 1 FROM meta.batch
                              WHERE source_code = p_source AND fichier_sha256 = p_sha
                                AND statut IN ('stage','integre')) THEN
    RETURN NULL;
  END IF;
  IF p_forcer THEN   -- on « libère » l'empreinte pour pouvoir recharger
    UPDATE meta.batch SET statut = 'ignore', message = 'remplacé par rechargement forcé'
     WHERE source_code = p_source AND fichier_sha256 = p_sha AND statut IN ('stage','integre');
  END IF;
  INSERT INTO meta.batch (source_code, fichier, fichier_sha256)
  VALUES (p_source, p_fichier, p_sha) RETURNING batch_id INTO v_id;
  RETURN v_id;
END $$;

-- Dernier batch « stagé » pas encore intégré pour une source
CREATE OR REPLACE FUNCTION meta.fn_batch_a_integrer(p_source text) RETURNS bigint
LANGUAGE sql STABLE AS $$
  SELECT max(batch_id) FROM meta.batch WHERE source_code = p_source AND statut = 'stage'
$$;

CREATE OR REPLACE FUNCTION meta.fn_batch_terminer(p_batch bigint, p_statut text, p_msg text DEFAULT NULL)
RETURNS void LANGUAGE sql AS $$
  UPDATE meta.batch SET statut = p_statut, message = coalesce(p_msg, message), termine_le = now()
   WHERE batch_id = p_batch;
$$;

-- =============================================================================
-- Fonctions utilitaires de nettoyage (typage sûr, normalisation des noms)
-- =============================================================================
-- Nombre robuste : '12,24' -> 12.24 ; '~50' -> 50 ; '' / 'non précisé' -> NULL
CREATE OR REPLACE FUNCTION staging.to_num(p text) RETURNS numeric
LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE s text;
BEGIN
  IF p IS NULL THEN RETURN NULL; END IF;
  s := btrim(p);
  IF s = '' THEN RETURN NULL; END IF;
  IF position('.' IN s) = 0 THEN s := replace(s, ',', '.'); ELSE s := replace(s, ',', ''); END IF;
  s := substring(s FROM '-?[0-9]+(?:\.[0-9]+)?');
  RETURN s::numeric;
EXCEPTION WHEN others THEN RETURN NULL;
END $$;

CREATE OR REPLACE FUNCTION staging.to_int(p text) RETURNS integer
LANGUAGE sql IMMUTABLE AS $$ SELECT round(staging.to_num(p))::int $$;

CREATE OR REPLACE FUNCTION staging.nz(p text) RETURNS text   -- '' -> NULL
LANGUAGE sql IMMUTABLE AS $$ SELECT nullif(btrim(p), '') $$;

-- Normalisation arabe : alif (أ إ آ ٱ -> ا), ة->ه, ى->ي, suppression tatweel,
-- diacritiques et espaces ; ponctuation retirée. Sert au rapprochement des noms.
CREATE OR REPLACE FUNCTION staging.norm_ar(p text) RETURNS text
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT nullif(
    regexp_replace(
      regexp_replace(
        translate(coalesce(p,''), 'أإآٱةىـ', 'ااااهي'),
        '[ً-ٰٟ]', '', 'g'),            -- harakat
      '[^ء-ي0-9a-zA-Z]', '', 'g'),          -- garder lettres/chiffres
    '')
$$;

-- Normalisation latine : minuscules, sans accents, sans espaces/ponctuation
CREATE OR REPLACE FUNCTION staging.norm_lat(p text) RETURNS text
LANGUAGE sql STABLE PARALLEL SAFE AS $$
  SELECT nullif(regexp_replace(lower(unaccent(coalesce(p,''))), '[^a-z0-9]', '', 'g'), '')
$$;

-- Arabe d'une chaîne mixte "Amtar امتار" -> "امتار"
CREATE OR REPLACE FUNCTION staging.extraire_ar(p text) RETURNS text
LANGUAGE sql IMMUTABLE AS $$
  SELECT nullif(btrim(regexp_replace(coalesce(p,''), '[^؀-ۿ ]', '', 'g')), '')
$$;

-- =============================================================================
-- STAGING : une seule table générique en JSONB.
--   + robuste aux changements de colonnes des fichiers (schema drift)
--   + chaque ligne garde son batch_id et son numéro de ligne (traçabilité)
-- =============================================================================
CREATE TABLE IF NOT EXISTS staging.raw_record (
    batch_id    bigint  NOT NULL REFERENCES meta.batch(batch_id) ON DELETE CASCADE,
    source_code text    NOT NULL,
    num_ligne   integer NOT NULL,
    data        jsonb   NOT NULL,
    charge_le   timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (batch_id, num_ligne)
);
CREATE INDEX IF NOT EXISTS ix_raw_source_batch ON staging.raw_record (source_code, batch_id);

-- =============================================================================
-- REF : référentiels conformes partagés par l'app (FK) et le DWH (dimensions)
-- =============================================================================
CREATE TABLE IF NOT EXISTS ref.niveau_risque (
    niveau_id    smallint PRIMARY KEY,
    code         text UNIQUE NOT NULL,
    libelle      text NOT NULL,
    score_min    numeric(5,4) NOT NULL,
    score_max    numeric(5,4) NOT NULL,
    couleur_hex  text NOT NULL,
    action_recommandee text
);
INSERT INTO ref.niveau_risque VALUES
 (1,'faible',  'Faible',   0.0000, 0.2500, '#2E7D32', 'Veille normale'),
 (2,'modere',  'Modéré',   0.2500, 0.5000, '#F9A825', 'Surveillance renforcée, vérifier les stocks'),
 (3,'eleve',   'Élevé',    0.5000, 0.7500, '#EF6C00', 'Signalement automatique, pré-positionner l''aide'),
 (4,'critique','Critique', 0.7500, 1.0001, '#C62828', 'Intervention prioritaire, alerter les autorités')
ON CONFLICT (niveau_id) DO UPDATE SET code = EXCLUDED.code, libelle = EXCLUDED.libelle,
  score_min = EXCLUDED.score_min, score_max = EXCLUDED.score_max, couleur_hex = EXCLUDED.couleur_hex,
  action_recommandee = EXCLUDED.action_recommandee;

CREATE OR REPLACE FUNCTION ref.fn_niveau_depuis_score(p_score numeric) RETURNS smallint
LANGUAGE sql STABLE AS $$
  SELECT niveau_id FROM ref.niveau_risque
   WHERE p_score >= score_min AND p_score < score_max ORDER BY niveau_id LIMIT 1
$$;

CREATE TABLE IF NOT EXISTS ref.type_signalement (
    type_signalement_id smallint PRIMARY KEY,
    code        text UNIQUE NOT NULL,
    libelle     text NOT NULL,
    categorie   text NOT NULL CHECK (categorie IN ('hydraulique','meteo','enclavement','social','sanitaire','autre'))
);
INSERT INTO ref.type_signalement VALUES
 (1,'inondation_crue',        'Risque d''inondation / crue d''oued',         'hydraulique'),
 (2,'lacher_barrage_aval',    'Lâcher / déversement de barrage en aval',     'hydraulique'),
 (3,'coupure_route',          'Route coupée (pluie, neige, glissement)',      'enclavement'),
 (4,'vague_froid_neige',      'Vague de froid / neige',                       'meteo'),
 (5,'isolement_sante',        'Accès aux soins compromis',                    'sanitaire'),
 (6,'penurie_alimentaire',    'Pénurie alimentaire / besoins de base',        'social'),
 (7,'penurie_eau',            'Pénurie d''eau potable',                       'social'),
 (8,'decrochage_scolaire',    'Risque de rupture de scolarité',               'social'),
 (9,'autre',                  'Autre',                                         'autre')
ON CONFLICT (type_signalement_id) DO UPDATE SET code = EXCLUDED.code, libelle = EXCLUDED.libelle, categorie = EXCLUDED.categorie;

CREATE TABLE IF NOT EXISTS ref.type_intervention (
    type_intervention_id smallint PRIMARY KEY,
    code        text UNIQUE NOT NULL,
    libelle     text NOT NULL,
    famille     text NOT NULL CHECK (famille IN ('materielle','sanitaire','education','logistique','infrastructure','financiere')),
    unite_defaut text
);
INSERT INTO ref.type_intervention VALUES
 (1,'panier_alimentaire',  'Paniers alimentaires',               'materielle',    'panier'),
 (2,'couvertures_chauffage','Couvertures / bois / chauffage',    'materielle',    'kit'),
 (3,'eau_potable',         'Distribution d''eau potable',        'materielle',    'litre'),
 (4,'caravane_medicale',   'Caravane médicale / soins',          'sanitaire',     'consultation'),
 (5,'medicaments',         'Médicaments',                        'sanitaire',     'boite'),
 (6,'fournitures_scolaires','Fournitures / soutien scolaire',    'education',     'kit'),
 (7,'transport_evacuation','Transport / évacuation',             'logistique',    'personne'),
 (8,'desenclavement_route','Désenclavement / réparation de piste','infrastructure','km'),
 (9,'vetements',           'Vêtements',                          'materielle',    'kit'),
 (10,'aide_financiere',    'Aide financière',                    'financiere',    'MAD')
ON CONFLICT (type_intervention_id) DO UPDATE SET code = EXCLUDED.code, libelle = EXCLUDED.libelle,
  famille = EXCLUDED.famille, unite_defaut = EXCLUDED.unite_defaut;

-- Statuts et transitions autorisées (vérifiées par trigger dans app)
CREATE TABLE IF NOT EXISTS ref.statut (
    entite   text NOT NULL,          -- intervention | demande | signalement | mise_en_relation
    code     text NOT NULL,
    libelle  text NOT NULL,
    ordre    smallint NOT NULL,
    est_final boolean NOT NULL DEFAULT false,
    PRIMARY KEY (entite, code)
);
INSERT INTO ref.statut VALUES
 ('intervention','planifiee','Planifiée',1,false), ('intervention','en_cours','En cours',2,false),
 ('intervention','realisee','Réalisée',3,true),    ('intervention','annulee','Annulée',4,true),
 ('demande','ouverte','Ouverte',1,false),          ('demande','en_relation','Mise en relation',2,false),
 ('demande','en_cours','En cours',3,false),        ('demande','satisfaite','Satisfaite',4,true),
 ('demande','annulee','Annulée',5,true),
 ('signalement','ouvert','Ouvert',1,false),        ('signalement','confirme','Confirmé terrain',2,false),
 ('signalement','en_traitement','En traitement',3,false), ('signalement','resolu','Résolu',4,true),
 ('signalement','faux_positif','Faux positif',5,true),    ('signalement','resolu_auto','Clos automatiquement',6,true),
 ('mise_en_relation','proposee','Proposée',1,false), ('mise_en_relation','acceptee','Acceptée',2,false),
 ('mise_en_relation','refusee','Refusée',3,true),    ('mise_en_relation','expiree','Expirée',4,true),
 ('mise_en_relation','annulee','Annulée',5,true)
ON CONFLICT (entite, code) DO NOTHING;

CREATE TABLE IF NOT EXISTS ref.transition_statut (
    entite text NOT NULL, de text NOT NULL, vers text NOT NULL,
    PRIMARY KEY (entite, de, vers),
    FOREIGN KEY (entite, de)   REFERENCES ref.statut(entite, code),
    FOREIGN KEY (entite, vers) REFERENCES ref.statut(entite, code)
);
INSERT INTO ref.transition_statut VALUES
 ('intervention','planifiee','en_cours'), ('intervention','planifiee','annulee'),
 ('intervention','en_cours','realisee'),  ('intervention','en_cours','annulee'),
 ('intervention','planifiee','realisee'),
 ('demande','ouverte','en_relation'), ('demande','ouverte','en_cours'), ('demande','ouverte','annulee'),
 ('demande','en_relation','en_cours'), ('demande','en_relation','ouverte'), ('demande','en_relation','annulee'),
 ('demande','en_cours','satisfaite'),  ('demande','en_cours','ouverte'), ('demande','en_cours','annulee'),
 ('demande','ouverte','satisfaite'),   ('demande','en_relation','satisfaite'),
 ('signalement','ouvert','confirme'), ('signalement','ouvert','faux_positif'), ('signalement','ouvert','resolu_auto'),
 ('signalement','ouvert','en_traitement'), ('signalement','confirme','en_traitement'),
 ('signalement','confirme','resolu'), ('signalement','en_traitement','resolu'), ('signalement','ouvert','resolu'),
 ('mise_en_relation','proposee','acceptee'), ('mise_en_relation','proposee','refusee'),
 ('mise_en_relation','proposee','expiree'),  ('mise_en_relation','acceptee','annulee'),
 ('mise_en_relation','proposee','annulee')
ON CONFLICT DO NOTHING;

-- Registre des douars (clé naturelle HCP) : cible des FK de l'application.
-- Alimenté automatiquement par le chargement de dwh.dim_douar.
CREATE TABLE IF NOT EXISTS ref.douar (
    code_douar text PRIMARY KEY CHECK (code_douar ~ '^[0-9]{13}$'),
    cree_le    timestamptz NOT NULL DEFAULT now()
);
