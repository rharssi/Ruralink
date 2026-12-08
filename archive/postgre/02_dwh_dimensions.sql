-- =============================================================================
-- RURALINK DWH — 02 : Dimensions
-- Conventions :
--   *_sk  = clé de substitution (surrogate) ; *_code / code_* = clé naturelle (BK)
--   SCD2  = valide_du / valide_au / est_courant + hash_attributs
--   Géo   = lat/lng (WGS84, ce que consomme Google Maps) + colonne geography
--           générée (calculs de distance PostGIS en mètres, index GiST/KNN)
-- =============================================================================

-- -----------------------------------------------------------------------------
-- dim_date (grain : 1 jour) — clé intelligente AAAAMMJJ
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS dwh.dim_date (
    date_key        integer PRIMARY KEY,           -- 20261127
    date_jour       date UNIQUE NOT NULL,
    annee           smallint NOT NULL,
    trimestre       smallint NOT NULL,
    mois            smallint NOT NULL,
    libelle_mois    text NOT NULL,
    semaine_iso     smallint NOT NULL,
    jour_mois       smallint NOT NULL,
    jour_semaine    smallint NOT NULL,             -- 1 = lundi
    libelle_jour    text NOT NULL,
    est_weekend     boolean NOT NULL,
    saison          text NOT NULL,                 -- hiver / printemps / ete / automne
    saison_pluies   boolean NOT NULL,              -- oct -> avr (Rif)
    campagne_agricole text NOT NULL                -- '2025-2026' (sept -> août)
);

INSERT INTO dwh.dim_date
SELECT to_char(d,'YYYYMMDD')::int, d::date,
       extract(year FROM d), extract(quarter FROM d), extract(month FROM d),
       (ARRAY['Janvier','Février','Mars','Avril','Mai','Juin','Juillet','Août',
              'Septembre','Octobre','Novembre','Décembre'])[extract(month FROM d)],
       extract(week FROM d), extract(day FROM d), extract(isodow FROM d),
       (ARRAY['Lundi','Mardi','Mercredi','Jeudi','Vendredi','Samedi','Dimanche'])[extract(isodow FROM d)],
       extract(isodow FROM d) IN (6,7),
       CASE WHEN extract(month FROM d) IN (12,1,2) THEN 'hiver'
            WHEN extract(month FROM d) IN (3,4,5)  THEN 'printemps'
            WHEN extract(month FROM d) IN (6,7,8)  THEN 'ete' ELSE 'automne' END,
       extract(month FROM d) IN (10,11,12,1,2,3,4),
       CASE WHEN extract(month FROM d) >= 9
            THEN extract(year FROM d)::int || '-' || (extract(year FROM d)::int + 1)
            ELSE (extract(year FROM d)::int - 1) || '-' || extract(year FROM d)::int END
FROM generate_series('2010-01-01'::date, '2035-12-31'::date, interval '1 day') d
ON CONFLICT (date_key) DO NOTHING;

CREATE OR REPLACE FUNCTION dwh.fn_date_key(p date) RETURNS integer
LANGUAGE sql IMMUTABLE AS $$ SELECT to_char(p, 'YYYYMMDD')::int $$;

-- -----------------------------------------------------------------------------
-- dim_commune (SCD1) — 27 communes rurales de la province
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS dwh.dim_commune (
    commune_sk      serial PRIMARY KEY,
    code_commune    text UNIQUE NOT NULL,          -- 'CC.MM' extrait du code douar HCP (ex. '03.03')
    code_hcp_rgph   text,                          -- '01.151.03.03' (fichier RGPH)
    nom_fr          text,
    nom_ar          text NOT NULL,
    cercle_ar       text,
    province        text NOT NULL DEFAULT 'Chefchaouen',
    region          text NOT NULL DEFAULT 'Tanger-Tétouan-Al Hoceima',
    nb_douars       integer,
    centroide_lat   numeric(9,6),                  -- calculé à partir des douars géocodés
    centroide_lng   numeric(9,6),
    geom            geography(Point,4326)
                    GENERATED ALWAYS AS (CASE WHEN centroide_lat IS NOT NULL
                      THEN ST_SetSRID(ST_MakePoint(centroide_lng, centroide_lat),4326)::geography END) STORED,
    batch_id        bigint,
    maj_le          timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ix_dim_commune_nom_ar ON dwh.dim_commune (staging.norm_ar(nom_ar));

-- -----------------------------------------------------------------------------
-- Référentiel OSM des villages/hameaux (coordonnées) — sert au géocodage
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS dwh.ref_village_osm (
    osm_id      text PRIMARY KEY,
    nom         text,
    nom_fr      text,
    nom_ar      text,
    nom_ar_norm text GENERATED ALWAYS AS (staging.norm_ar(coalesce(nom_ar, staging.extraire_ar(nom)))) STORED,
    type        text,
    statut      text,
    position_fiable boolean NOT NULL DEFAULT true,
    wikidata    text,
    lat         numeric(9,6) NOT NULL,
    lng         numeric(9,6) NOT NULL,
    geom        geography(Point,4326) GENERATED ALWAYS AS (ST_SetSRID(ST_MakePoint(lng,lat),4326)::geography) STORED,
    batch_id    bigint,
    maj_le      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ix_village_nom_norm ON dwh.ref_village_osm (nom_ar_norm);
CREATE INDEX IF NOT EXISTS ix_village_nom_trgm ON dwh.ref_village_osm USING gin (nom_ar_norm gin_trgm_ops);
CREATE INDEX IF NOT EXISTS ix_village_geom     ON dwh.ref_village_osm USING gist (geom);

-- Corrections manuelles de position (ex. un coordinateur déplace le marqueur
-- sur Google Maps). Prioritaires sur le géocodage automatique.
CREATE TABLE IF NOT EXISTS dwh.correction_position (
    objet_type  text NOT NULL CHECK (objet_type IN ('douar','infrastructure','geographie')),
    objet_code  text NOT NULL,              -- code_douar ou code_source
    lat         numeric(9,6) NOT NULL CHECK (lat BETWEEN 34 AND 36),
    lng         numeric(9,6) NOT NULL CHECK (lng BETWEEN -6.5 AND -4),
    source      text NOT NULL DEFAULT 'google_maps_manuel',
    saisi_par   text,
    commentaire text,
    saisi_le    timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (objet_type, objet_code)
);

-- Résultat du géocodage (1 ligne par douar, recalculé à chaque chargement)
CREATE TABLE IF NOT EXISTS dwh.douar_geocodage (
    code_douar  text PRIMARY KEY,
    lat         numeric(9,6),
    lng         numeric(9,6),
    methode     text NOT NULL CHECK (methode IN ('manuel','osm_exact_unique','osm_exact_proche',
                                                 'osm_flou','centroide_commune','non_localise')),
    confiance   numeric(3,2) NOT NULL,
    osm_id      text,
    similarite  numeric(4,3),
    calcule_le  timestamptz NOT NULL DEFAULT now()
);

-- -----------------------------------------------------------------------------
-- dim_douar (SCD2) — grain : 1 version d'un douar
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS dwh.dim_douar (
    douar_sk          bigserial PRIMARY KEY,
    code_douar        text NOT NULL REFERENCES ref.douar(code_douar),   -- BK HCP 13 chiffres
    nom_ar            text NOT NULL,
    nom_fr            text,                         -- issu du match OSM si disponible
    type_douar        text,                         -- groupé / fragmenté / dispersé
    type_douar_ar     text,
    fraction_ar       text,
    cercle_ar         text,
    commune_sk        integer REFERENCES dwh.dim_commune(commune_sk),
    code_commune      text,
    lat               numeric(9,6),
    lng               numeric(9,6),
    geom              geography(Point,4326)
                      GENERATED ALWAYS AS (CASE WHEN lat IS NOT NULL
                        THEN ST_SetSRID(ST_MakePoint(lng,lat),4326)::geography END) STORED,
    geocodage_methode text,
    geocodage_confiance numeric(3,2),
    osm_id_village    text,
    distance_chefchaouen_km numeric(7,2),          -- vol d'oiseau depuis la ville
    -- SCD2
    hash_attributs    text NOT NULL,
    valide_du         date NOT NULL,
    valide_au         date NOT NULL DEFAULT '9999-12-31',
    est_courant       boolean NOT NULL DEFAULT true,
    batch_id          bigint,
    cree_le           timestamptz NOT NULL DEFAULT now(),
    CHECK (valide_au >= valide_du)
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_dim_douar_courant ON dwh.dim_douar (code_douar) WHERE est_courant;
CREATE UNIQUE INDEX IF NOT EXISTS ux_dim_douar_version ON dwh.dim_douar (code_douar, valide_du);
CREATE INDEX IF NOT EXISTS ix_dim_douar_geom    ON dwh.dim_douar USING gist (geom) WHERE est_courant;
CREATE INDEX IF NOT EXISTS ix_dim_douar_commune ON dwh.dim_douar (commune_sk) WHERE est_courant;
CREATE INDEX IF NOT EXISTS ix_dim_douar_nom_trgm ON dwh.dim_douar USING gin (staging.norm_ar(nom_ar) gin_trgm_ops);
CREATE INDEX IF NOT EXISTS ix_dim_douar_nomfr_trgm ON dwh.dim_douar USING gin (lower(nom_fr) gin_trgm_ops);

-- Version du douar valide à une date (pour rattacher les faits historiques)
CREATE OR REPLACE FUNCTION dwh.fn_douar_sk(p_code text, p_date date DEFAULT current_date)
RETURNS bigint LANGUAGE sql STABLE AS $$
  SELECT douar_sk FROM dwh.dim_douar
   WHERE code_douar = p_code AND p_date BETWEEN valide_du AND valide_au
   ORDER BY valide_du DESC LIMIT 1
$$;

-- -----------------------------------------------------------------------------
-- dim_infrastructure (SCD2) — services & ouvrages : écoles, collèges, lycées,
-- centres de santé, hôpitaux, marchés/souks, barrages, stations...
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS dwh.dim_infrastructure (
    infra_sk        bigserial PRIMARY KEY,
    code_source     text NOT NULL,                  -- osm_id ('node/123') ou 'BARRAGE:<slug>'
    categorie       text NOT NULL CHECK (categorie IN ('ecole_primaire','ecole','college','lycee',
                       'centre_sante','hopital','hopital_specialise','cabinet_medical',
                       'marche_urbain','souk','barrage','autre')),
    famille         text NOT NULL CHECK (famille IN ('education','sante','marche','hydraulique','autre')),
    nom             text,
    nom_ar          text,
    type_source     text,                           -- libellé d'origine
    statut          text,                           -- 'confirmé OSM', 'En service', 'En chantier'...
    attributs       jsonb NOT NULL DEFAULT '{}',    -- capacité barrage, coût, oued, remarques...
    doublon_possible boolean NOT NULL DEFAULT false,
    lat             numeric(9,6),
    lng             numeric(9,6),
    geom            geography(Point,4326)
                    GENERATED ALWAYS AS (CASE WHEN lat IS NOT NULL
                      THEN ST_SetSRID(ST_MakePoint(lng,lat),4326)::geography END) STORED,
    source_donnee   text,
    hash_attributs  text NOT NULL,
    valide_du       date NOT NULL,
    valide_au       date NOT NULL DEFAULT '9999-12-31',
    est_courant     boolean NOT NULL DEFAULT true,
    batch_id        bigint,
    cree_le         timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_dim_infra_courant ON dwh.dim_infrastructure (code_source) WHERE est_courant;
CREATE INDEX IF NOT EXISTS ix_dim_infra_geom ON dwh.dim_infrastructure USING gist (geom) WHERE est_courant;
CREATE INDEX IF NOT EXISTS ix_dim_infra_cat  ON dwh.dim_infrastructure (categorie) WHERE est_courant;

-- -----------------------------------------------------------------------------
-- dim_geographie (SCD1) — objets naturels : sommets, cols, cascades, oueds,
-- plans d'eau, sites naturels. Utile pour les features ML (proximité de l'eau).
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS dwh.dim_geographie (
    geo_sk       serial PRIMARY KEY,
    code_source  text UNIQUE NOT NULL,              -- osm_id ou '<categorie>:<slug nom>'
    categorie    text NOT NULL CHECK (categorie IN ('sommet','col','cascade','oued','plan_eau','site_naturel','source')),
    type_detail  text,
    nom          text,
    altitude_m   numeric(7,1),
    surface_ha   numeric(12,4),
    longueur_km  numeric(8,2),
    description  text,
    attributs    jsonb NOT NULL DEFAULT '{}',
    lat          numeric(9,6),
    lng          numeric(9,6),
    geom         geography(Point,4326)
                 GENERATED ALWAYS AS (CASE WHEN lat IS NOT NULL
                   THEN ST_SetSRID(ST_MakePoint(lng,lat),4326)::geography END) STORED,
    source_donnee text,
    batch_id     bigint,
    maj_le       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ix_dim_geo_geom ON dwh.dim_geographie USING gist (geom);

-- Couche routes OSM (lignes) pour l'affichage carte
CREATE TABLE IF NOT EXISTS dwh.ref_route_osm (
    osm_id      text PRIMARY KEY,
    highway     text,
    nom         text,
    surface     text,
    est_revetue boolean,
    longueur_m  numeric(10,1),
    geom        geometry(Geometry,4326),
    batch_id    bigint
);
CREATE INDEX IF NOT EXISTS ix_route_geom ON dwh.ref_route_osm USING gist (geom);

-- -----------------------------------------------------------------------------
-- dim_station_meteo (SCD1) — stations réelles ET points de grille virtuels
-- (ex. point Open-Meteo par zone de douars)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS dwh.dim_station_meteo (
    station_sk   serial PRIMARY KEY,
    code_station text UNIQUE NOT NULL,
    nom          text NOT NULL,
    type_station text NOT NULL CHECK (type_station IN ('station_officielle','localisation_climat','point_grille','reference')),
    dans_province boolean NOT NULL DEFAULT false,
    lat          numeric(9,6),
    lng          numeric(9,6),
    altitude_m   numeric(7,1),
    geom         geography(Point,4326)
                 GENERATED ALWAYS AS (CASE WHEN lat IS NOT NULL
                   THEN ST_SetSRID(ST_MakePoint(lng,lat),4326)::geography END) STORED,
    source_donnee text,
    maj_le       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ix_station_geom ON dwh.dim_station_meteo USING gist (geom);

-- -----------------------------------------------------------------------------
-- dim_modele_ml — 1 ligne par version de modèle
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS dwh.dim_modele_ml (
    modele_sk        serial PRIMARY KEY,
    nom              text NOT NULL,
    version          text NOT NULL,
    algorithme       text,
    cible            text,                   -- ex. 'risque_signalement_72h'
    features         jsonb NOT NULL DEFAULT '[]',
    hyperparametres  jsonb NOT NULL DEFAULT '{}',
    metriques        jsonb NOT NULL DEFAULT '{}',   -- AUC, F1, recall@k...
    entraine_le      timestamptz,
    est_actif        boolean NOT NULL DEFAULT false,
    cree_le          timestamptz NOT NULL DEFAULT now(),
    UNIQUE (nom, version)
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_modele_actif ON dwh.dim_modele_ml (nom) WHERE est_actif;

-- -----------------------------------------------------------------------------
-- dim_acteur (SCD1, SANS données personnelles) — aidants & bénéficiaires.
-- Les PII (téléphone, adresse...) restent dans app.acteur_contact.
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS dwh.dim_acteur (
    acteur_sk      bigserial PRIMARY KEY,
    acteur_id      uuid UNIQUE NOT NULL,
    role_acteur    text NOT NULL,          -- aidant / beneficiaire
    type_acteur    text NOT NULL,          -- donateur, benevole, association, equipe_terrain, foyer...
    organisation   text,                   -- uniquement pour les personnes morales
    code_commune   text,
    code_douar     text,
    est_verifie    boolean,
    est_actif      boolean,
    date_inscription_key integer REFERENCES dwh.dim_date(date_key),
    maj_le         timestamptz NOT NULL DEFAULT now()
);

-- -----------------------------------------------------------------------------
-- Dimensions de référence conformes (vues sur ref.* — une seule source de vérité
-- pour l'application et le DWH)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE VIEW dwh.dim_niveau_risque AS
  SELECT niveau_id AS niveau_risque_sk, code, libelle, score_min, score_max, couleur_hex, action_recommandee
  FROM ref.niveau_risque;

CREATE OR REPLACE VIEW dwh.dim_type_signalement AS
  SELECT type_signalement_id AS type_signalement_sk, code, libelle, categorie FROM ref.type_signalement;

CREATE OR REPLACE VIEW dwh.dim_type_intervention AS
  SELECT type_intervention_id AS type_intervention_sk, code, libelle, famille, unite_defaut FROM ref.type_intervention;

CREATE OR REPLACE VIEW dwh.dim_statut AS
  SELECT entite, code, libelle, ordre, est_final FROM ref.statut;

-- Paramétrage de l'indice d'isolement (seuil = distance à laquelle la
-- composante vaut 100 ; poids = contribution à l'indice global)
CREATE TABLE IF NOT EXISTS dwh.param_indice_isolement (
    composante text PRIMARY KEY,
    seuil_km   numeric(6,2) NOT NULL CHECK (seuil_km > 0),
    poids      numeric(4,3) NOT NULL CHECK (poids >= 0),
    version    text NOT NULL DEFAULT 'v1'
);
INSERT INTO dwh.param_indice_isolement VALUES
 ('route_goudronnee', 10, 0.20, 'v1'),
 ('ecole_primaire',    3, 0.15, 'v1'),
 ('college_lycee',    20, 0.20, 'v1'),
 ('centre_sante',     20, 0.25, 'v1'),
 ('marche',           25, 0.20, 'v1')
ON CONFLICT (composante) DO NOTHING;
