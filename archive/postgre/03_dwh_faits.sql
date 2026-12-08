-- =============================================================================
-- RURALINK DWH — 03 : Tables de faits
-- Chaque fait précise son GRAIN et sa clé d'unicité métier (= clé d'upsert).
-- =============================================================================

-- -----------------------------------------------------------------------------
-- F1. fait_accessibilite_douar — SNAPSHOT PÉRIODIQUE
-- Grain : 1 douar × 1 date de mesure × 1 source de mesure
--   ex. (douar X, 2024-09-01, 'HCP_RGPH2024') puis (douar X, 2027-01-15, 'OSRM_v1')
-- Historisation : une nouvelle mesure = une nouvelle ligne ; relancer la même
-- mesure (même date + source) = UPDATE (ON CONFLICT) => idempotent.
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS dwh.fait_accessibilite_douar (
    douar_sk                 bigint  NOT NULL REFERENCES dwh.dim_douar(douar_sk),
    date_mesure_key          integer NOT NULL REFERENCES dwh.dim_date(date_key),
    source_mesure            text    NOT NULL,      -- HCP_RGPH2024 | OSM_POSTGIS | GOOGLE_ROUTES | OSRM...
    -- distances mesurées (km)
    dist_route_goudronnee_km numeric(7,3),
    dist_route_carrossable_km numeric(7,3),
    dist_ecole_primaire_km   numeric(7,3),
    dist_college_km          numeric(7,3),
    dist_lycee_km            numeric(7,3),
    dist_college_lycee_km    numeric(7,3),          -- min(collège, lycée)
    dist_centre_sante_km     numeric(7,3),
    dist_marche_km           numeric(7,3),
    -- temps de trajet (minutes) si la source les fournit (Google Routes, OSRM)
    tps_ecole_min            numeric(7,1),
    tps_college_lycee_min    numeric(7,1),
    tps_centre_sante_min     numeric(7,1),
    tps_marche_min           numeric(7,1),
    -- équipement le plus proche (si calculé géographiquement)
    infra_ecole_sk           bigint REFERENCES dwh.dim_infrastructure(infra_sk),
    infra_college_lycee_sk   bigint REFERENCES dwh.dim_infrastructure(infra_sk),
    infra_sante_sk           bigint REFERENCES dwh.dim_infrastructure(infra_sk),
    infra_marche_sk          bigint REFERENCES dwh.dim_infrastructure(infra_sk),
    -- indices d'isolement (0 = très accessible, 100 = très isolé)
    idx_route                numeric(5,1),
    idx_ecole                numeric(5,1),
    idx_college_lycee        numeric(5,1),
    idx_sante                numeric(5,1),
    idx_marche               numeric(5,1),
    indice_isolement         numeric(5,1),
    classe_isolement         text CHECK (classe_isolement IN ('faible','moyen','fort','tres_fort')),
    version_indice           text,
    -- qualité
    est_impute               boolean NOT NULL DEFAULT false,
    colonnes_imputees        text[],
    batch_id                 bigint,
    maj_le                   timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (douar_sk, date_mesure_key, source_mesure)
);
CREATE INDEX IF NOT EXISTS ix_fa_date ON dwh.fait_accessibilite_douar (date_mesure_key);

-- -----------------------------------------------------------------------------
-- F2. fait_indicateurs_commune — SNAPSHOT (millésime)
-- Grain : 1 commune × 1 millésime (RGPH 2024, ...)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS dwh.fait_indicateurs_commune (
    commune_sk              integer NOT NULL REFERENCES dwh.dim_commune(commune_sk),
    millesime               smallint NOT NULL,
    population              integer,
    menages                 integer,
    taux_handicap_pct       numeric(5,2),
    taux_analphabetisme_pct numeric(5,2),
    taux_scolarisation_6_11_pct numeric(5,2),
    eau_courante_pct        numeric(5,2),
    electricite_pct         numeric(5,2),
    ipm_pct                 numeric(6,2),           -- indice de pauvreté multidimensionnelle
    taux_pauvrete_pct       numeric(5,2),
    taux_vulnerabilite_pct  numeric(5,2),
    niveau_etudes           jsonb,                  -- répartition par niveau
    privations_ipm          jsonb,                  -- santé / éducation / conditions de vie
    logement                jsonb,                  -- typologie des logements (RGPH détail)
    dist_moy_services       jsonb,                  -- distances moyennes communales (RGPH)
    batch_id                bigint,
    maj_le                  timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (commune_sk, millesime)
);

-- -----------------------------------------------------------------------------
-- F3. fait_population_douar — SNAPSHOT (recensement)
-- Grain : 1 douar × 1 millésime
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS dwh.fait_population_douar (
    douar_sk    bigint   NOT NULL REFERENCES dwh.dim_douar(douar_sk),
    millesime   smallint NOT NULL,
    population  integer,
    menages     integer,
    taille_moyenne_menage numeric(4,2) GENERATED ALWAYS AS
                (CASE WHEN menages > 0 THEN round(population::numeric / menages, 2) END) STORED,
    source      text NOT NULL DEFAULT 'HCP_RGPH2024',
    batch_id    bigint,
    maj_le      timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (douar_sk, millesime)
);

-- -----------------------------------------------------------------------------
-- F4. Météo
--  a) fait_climat_normale_mensuelle — Grain : 1 station × 1 mois (1..12, 0 = année) × source
--  b) fait_pluviometrie_annuelle    — Grain : 1 station × 1 campagne
--  c) fait_meteo_journaliere        — Grain : 1 station × 1 jour cible × type (observation /
--     prevision) × date d'émission. Une prévision ré-émise le même jour = UPDATE.
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS dwh.fait_climat_normale_mensuelle (
    station_sk      integer  NOT NULL REFERENCES dwh.dim_station_meteo(station_sk),
    mois            smallint NOT NULL CHECK (mois BETWEEN 0 AND 12),
    source_donnee   text     NOT NULL,
    temp_moy_c      numeric(4,1),
    temp_min_c      numeric(4,1),
    temp_max_c      numeric(4,1),
    precipitation_mm numeric(6,1),
    humidite_pct    numeric(4,1),
    jours_pluie     numeric(4,1),
    heures_soleil_jour numeric(4,1),
    batch_id        bigint,
    PRIMARY KEY (station_sk, mois, source_donnee)
);

CREATE TABLE IF NOT EXISTS dwh.fait_pluviometrie_annuelle (
    station_sk      integer NOT NULL REFERENCES dwh.dim_station_meteo(station_sk),
    campagne        text    NOT NULL,                 -- '2024-2025'
    annee_fin       smallint NOT NULL,
    precipitation_mm numeric(7,1),
    source_donnee   text,
    batch_id        bigint,
    PRIMARY KEY (station_sk, campagne)
);

CREATE TABLE IF NOT EXISTS dwh.fait_meteo_journaliere (
    station_sk        integer NOT NULL REFERENCES dwh.dim_station_meteo(station_sk),
    date_key          integer NOT NULL REFERENCES dwh.dim_date(date_key),
    type_donnee       text    NOT NULL CHECK (type_donnee IN ('observation','prevision')),
    date_emission_key integer NOT NULL REFERENCES dwh.dim_date(date_key),
    precipitation_mm  numeric(6,1),
    neige_cm          numeric(6,1),
    temp_min_c        numeric(4,1),
    temp_max_c        numeric(4,1),
    vent_rafale_kmh   numeric(5,1),
    vigilance         smallint CHECK (vigilance BETWEEN 0 AND 3),  -- 0 vert,1 jaune,2 orange,3 rouge
    source_donnee     text NOT NULL,
    batch_id          bigint,
    maj_le            timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (station_sk, date_key, type_donnee, date_emission_key)
);
CREATE INDEX IF NOT EXISTS ix_meteo_date ON dwh.fait_meteo_journaliere (date_key, type_donnee);

-- Pont douar -> stations les plus proches (recalculé au chargement)
CREATE TABLE IF NOT EXISTS dwh.pont_douar_station (
    code_douar   text    NOT NULL REFERENCES ref.douar(code_douar),
    station_sk   integer NOT NULL REFERENCES dwh.dim_station_meteo(station_sk),
    rang         smallint NOT NULL,
    distance_km  numeric(7,2),
    PRIMARY KEY (code_douar, rang)
);

-- -----------------------------------------------------------------------------
-- F5. fait_etat_barrage — SNAPSHOT PÉRIODIQUE
-- Grain : 1 barrage × 1 date d'observation × source
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS dwh.fait_etat_barrage (
    infra_sk           bigint  NOT NULL REFERENCES dwh.dim_infrastructure(infra_sk),
    date_key           integer NOT NULL REFERENCES dwh.dim_date(date_key),
    source_donnee      text    NOT NULL,
    capacite_mm3       numeric(9,2),
    volume_mm3         numeric(9,2),
    taux_remplissage_pct numeric(5,1),
    debit_lache_m3s    numeric(9,2),
    alerte_aval        boolean,
    batch_id           bigint,
    maj_le             timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (infra_sk, date_key, source_donnee)
);

-- Pont douar -> barrage (distance, position aval) — rempli dès que les barrages
-- ont des coordonnées (cf. dwh.correction_position)
CREATE TABLE IF NOT EXISTS dwh.pont_douar_barrage (
    code_douar   text   NOT NULL REFERENCES ref.douar(code_douar),
    infra_sk     bigint NOT NULL REFERENCES dwh.dim_infrastructure(infra_sk),
    distance_km  numeric(7,2) NOT NULL,
    est_aval     boolean,                 -- à renseigner via analyse hydrologique (MNT)
    PRIMARY KEY (code_douar, infra_sk)
);

-- -----------------------------------------------------------------------------
-- F6. fait_prediction_risque — TRANSACTIONNEL (append-only)
-- Grain : 1 douar × 1 version de modèle × 1 exécution (predit_le) × 1 horizon
-- Jamais d'UPDATE destructif : l'historique complet des scores est conservé.
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS dwh.fait_prediction_risque (
    prediction_sk     bigserial PRIMARY KEY,
    douar_sk          bigint   NOT NULL REFERENCES dwh.dim_douar(douar_sk),
    modele_sk         integer  NOT NULL REFERENCES dwh.dim_modele_ml(modele_sk),
    date_prediction_key integer NOT NULL REFERENCES dwh.dim_date(date_key),
    predit_le         timestamptz NOT NULL,
    horizon_h         smallint NOT NULL DEFAULT 72,
    date_cible_key    integer REFERENCES dwh.dim_date(date_key),
    score_risque      numeric(5,4) NOT NULL CHECK (score_risque BETWEEN 0 AND 1),
    niveau_risque_sk  smallint NOT NULL REFERENCES ref.niveau_risque(niveau_id),
    type_signalement_sk smallint REFERENCES ref.type_signalement(type_signalement_id),  -- risque dominant
    probabilites      jsonb NOT NULL DEFAULT '{}',   -- {"inondation_crue":0.61, "coupure_route":0.4}
    facteurs          jsonb NOT NULL DEFAULT '[]',   -- explications (SHAP / règles)
    features          jsonb NOT NULL DEFAULT '{}',   -- snapshot des entrées (reproductibilité)
    -- mesures dénormalisées utiles au dashboard
    precip_prevue_72h_mm numeric(6,1),
    dist_barrage_km   numeric(7,2),
    batch_id          bigint,
    cree_le           timestamptz NOT NULL DEFAULT now(),
    UNIQUE (douar_sk, modele_sk, predit_le, horizon_h)
);
CREATE INDEX IF NOT EXISTS ix_pred_douar_date ON dwh.fait_prediction_risque (douar_sk, predit_le DESC);
CREATE INDEX IF NOT EXISTS ix_pred_niveau     ON dwh.fait_prediction_risque (niveau_risque_sk, predit_le DESC);

-- -----------------------------------------------------------------------------
-- F7. Faits issus de l'application (synchronisés incrémentalement depuis app.*)
--  a) fait_signalement   — SNAPSHOT ACCUMULATIF ; grain : 1 signalement
--  b) fait_demande_aide  — SNAPSHOT ACCUMULATIF ; grain : 1 demande
--  c) fait_intervention  — SNAPSHOT ACCUMULATIF ; grain : 1 intervention
--  d) fait_evenement_statut — TRANSACTIONNEL ; grain : 1 changement de statut
-- Les snapshots accumulatifs sont mis à jour (upsert) quand le cycle de vie avance.
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS dwh.fait_signalement (
    signalement_id    uuid PRIMARY KEY,
    douar_sk          bigint  NOT NULL REFERENCES dwh.dim_douar(douar_sk),
    type_signalement_sk smallint NOT NULL REFERENCES ref.type_signalement(type_signalement_id),
    niveau_risque_sk  smallint REFERENCES ref.niveau_risque(niveau_id),
    origine           text NOT NULL,
    prediction_sk     bigint REFERENCES dwh.fait_prediction_risque(prediction_sk),
    statut            text NOT NULL,
    date_creation_key integer REFERENCES dwh.dim_date(date_key),
    date_confirmation_key integer REFERENCES dwh.dim_date(date_key),
    date_resolution_key integer REFERENCES dwh.dim_date(date_key),
    delai_resolution_h numeric(8,1),
    nb_interventions  integer NOT NULL DEFAULT 0,
    maj_source_le     timestamptz NOT NULL,
    maj_le            timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS dwh.fait_demande_aide (
    demande_id         uuid PRIMARY KEY,
    douar_sk           bigint  NOT NULL REFERENCES dwh.dim_douar(douar_sk),
    type_intervention_sk smallint NOT NULL REFERENCES ref.type_intervention(type_intervention_id),
    beneficiaire_sk    bigint REFERENCES dwh.dim_acteur(acteur_sk),
    signalement_id     uuid,
    urgence            smallint,
    nb_personnes       integer,
    quantite_demandee  numeric(12,2),
    statut             text NOT NULL,
    date_creation_key  integer REFERENCES dwh.dim_date(date_key),
    date_satisfaction_key integer REFERENCES dwh.dim_date(date_key),
    delai_1re_mise_en_relation_h numeric(8,1),
    delai_satisfaction_h numeric(8,1),
    nb_mises_en_relation integer NOT NULL DEFAULT 0,
    maj_source_le      timestamptz NOT NULL,
    maj_le             timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS dwh.fait_intervention (
    intervention_id      uuid PRIMARY KEY,
    douar_sk             bigint  NOT NULL REFERENCES dwh.dim_douar(douar_sk),
    type_intervention_sk smallint NOT NULL REFERENCES ref.type_intervention(type_intervention_id),
    responsable_sk       bigint REFERENCES dwh.dim_acteur(acteur_sk),
    demande_id           uuid,
    signalement_id       uuid,
    statut               text NOT NULL,
    date_creation_key    integer REFERENCES dwh.dim_date(date_key),
    date_planifiee_key   integer REFERENCES dwh.dim_date(date_key),
    date_debut_key       integer REFERENCES dwh.dim_date(date_key),
    date_fin_key         integer REFERENCES dwh.dim_date(date_key),
    duree_h              numeric(8,1),
    delai_depuis_demande_h numeric(8,1),
    nb_participants      integer NOT NULL DEFAULT 0,
    nb_preuves           integer NOT NULL DEFAULT 0,
    nb_beneficiaires     integer,
    quantite_livree      numeric(12,2),
    cout_estime_mad      numeric(12,2),
    maj_source_le        timestamptz NOT NULL,
    maj_le               timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ix_fi_douar  ON dwh.fait_intervention (douar_sk);
CREATE INDEX IF NOT EXISTS ix_fi_statut ON dwh.fait_intervention (statut);

CREATE TABLE IF NOT EXISTS dwh.fait_evenement_statut (
    evenement_id   bigint PRIMARY KEY,           -- = app.journal_statut.id
    entite         text NOT NULL,
    entite_id      uuid NOT NULL,
    ancien_statut  text,
    nouveau_statut text NOT NULL,
    date_key       integer NOT NULL REFERENCES dwh.dim_date(date_key),
    horodatage     timestamptz NOT NULL,
    acteur_sk      bigint REFERENCES dwh.dim_acteur(acteur_sk)
);
CREATE INDEX IF NOT EXISTS ix_fes_entite ON dwh.fait_evenement_statut (entite, entite_id);
