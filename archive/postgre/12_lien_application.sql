-- =============================================================================
-- RURALINK — 12 : Lien entre le data warehouse et l'application web
--
-- L'application (index.html, js/app.js, chatbot) lit UN objet JSON au format
-- de data/data.json : { meta, communes, cercles, rows, geo }.
-- Ce script :
--   1. stocke chaque calcul de l'indice (pipeline/build_data.py --source dwh --publier)
--      dans dwh.publication_indice (en-tête) + dwh.fait_indice_acces_douar (1 ligne par douar) ;
--   2. expose api.app_donnees() qui renvoie la publication active AU MÊME FORMAT que
--      data.json, avec les positions corrigées à la main (dwh.correction_position) ;
--   3. ajoute la vue mart.v_indice_acces_courant (lecture simple pour BI / chatbot).
-- Exécution : psql -d ruralink -f sql/12_lien_application.sql   (après 00 à 11)
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Publications de l'indice (une ligne par calcul publié)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS dwh.publication_indice (
    publication_id  serial PRIMARY KEY,
    publie_le       timestamptz NOT NULL DEFAULT now(),
    source_donnees  text        NOT NULL,              -- 'dwh' ou 'csv'
    empreinte       text        NOT NULL UNIQUE,       -- md5 du contenu => republier le même calcul ne duplique rien
    nb_douars       integer     NOT NULL,
    meta            jsonb       NOT NULL,              -- paramètres, seuils Jenks, poids, profils...
    communes        jsonb       NOT NULL,
    cercles         jsonb       NOT NULL,
    geo             jsonb       NOT NULL,              -- couches de la carte (écoles, sommets, eau, centres)
    est_active      boolean     NOT NULL DEFAULT false
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_publication_active ON dwh.publication_indice (est_active) WHERE est_active;

-- -----------------------------------------------------------------------------
-- 2. Fait : indice d'accès par douar et par publication (historisé)
--    Grain : 1 douar × 1 publication
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS dwh.fait_indice_acces_douar (
    publication_id   integer  NOT NULL REFERENCES dwh.publication_indice(publication_id) ON DELETE CASCADE,
    code_douar       text     NOT NULL REFERENCES ref.douar(code_douar),
    douar_sk         bigint   REFERENCES dwh.dim_douar(douar_sk),
    ordre            integer  NOT NULL,                 -- ordre des lignes dans l'application
    indice           smallint,                           -- indice renforcé 0..99 (poids experts)
    niveau           smallint,                           -- 0 critique, 1 élevé, 2 modéré, 3 faible
    notes            smallint[],                         -- 6 notes : santé, primaire, collège, lycée, route, piste
    distances_km     numeric[],                          -- 6 distances utilisées (après imputation)
    priorite         numeric(6,2),
    rang_priorite    integer,
    profil           smallint,
    fiabilite        smallint,
    est_estime       boolean,
    position_exacte  boolean,
    ligne            jsonb    NOT NULL,                  -- ligne complète au format de l'application
    PRIMARY KEY (publication_id, code_douar)
);
CREATE INDEX IF NOT EXISTS ix_fiad_code ON dwh.fait_indice_acces_douar (code_douar);

-- -----------------------------------------------------------------------------
-- 3. Publication (appelée par build_data.py) — idempotente
--   p_blob    : l'objet complet au format data.json
--   p_calculs : [{"code","indice","niveau","priorite","rang"}] (valeurs calculées par le pipeline)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION dwh.sp_publier_indice(p_blob jsonb, p_calculs jsonb, p_source text DEFAULT 'dwh')
RETURNS integer LANGUAGE plpgsql AS $$
DECLARE v_id integer; v_hash text := md5(p_blob::text); t0 timestamptz := clock_timestamp();
BEGIN
  SELECT publication_id INTO v_id FROM dwh.publication_indice WHERE empreinte = v_hash;
  IF v_id IS NULL THEN
    INSERT INTO dwh.publication_indice (source_donnees, empreinte, nb_douars, meta, communes, cercles, geo)
    VALUES (p_source, v_hash, jsonb_array_length(p_blob->'rows'), p_blob->'meta', p_blob->'communes',
            p_blob->'cercles', p_blob->'geo')
    RETURNING publication_id INTO v_id;

    INSERT INTO ref.douar (code_douar)
    SELECT r->>0 FROM jsonb_array_elements(p_blob->'rows') r ON CONFLICT DO NOTHING;

    INSERT INTO dwh.fait_indice_acces_douar (publication_id, code_douar, douar_sk, ordre, indice, niveau, notes,
           distances_km, priorite, rang_priorite, profil, fiabilite, est_estime, position_exacte, ligne)
    SELECT v_id, r.l->>0, dwh.fn_douar_sk(r.l->>0, current_date), r.n,
           (c.x->>'indice')::smallint, (c.x->>'niveau')::smallint,
           (SELECT array_agg(v::smallint ORDER BY o) FROM jsonb_array_elements_text(c.x->'notes') WITH ORDINALITY t(v, o)),
           (SELECT array_agg(v::numeric ORDER BY o) FROM jsonb_array_elements_text(r.l->8) WITH ORDINALITY t(v, o)),
           (c.x->>'priorite')::numeric, (c.x->>'rang')::int,
           (r.l->10->>2)::smallint, (r.l->10->>7)::smallint, (r.l->10->>0)::int = 1, (r.l->9->>2)::int = 1,
           r.l
    FROM jsonb_array_elements(p_blob->'rows') WITH ORDINALITY r(l, n)
    LEFT JOIN jsonb_array_elements(p_calculs) c(x) ON c.x->>'code' = r.l->>0;
  END IF;

  UPDATE dwh.publication_indice SET est_active = false WHERE est_active AND publication_id <> v_id;
  UPDATE dwh.publication_indice SET est_active = true  WHERE publication_id = v_id;
  PERFORM meta.log('publication_indice', NULL, (SELECT nb_douars FROM dwh.publication_indice WHERE publication_id = v_id), t0,
                   'publication ' || v_id);
  RETURN v_id;
END $$;

-- -----------------------------------------------------------------------------
-- 4. Données de l'application (même format que data/data.json)
--    Les positions corrigées à la main (glisser-déposer sur la carte) remplacent
--    celles de la publication, sans recalcul.
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION api.app_donnees()
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT jsonb_build_object(
    'meta', p.meta, 'communes', p.communes, 'cercles', p.cercles, 'geo', p.geo,
    'rows', (SELECT jsonb_agg(CASE WHEN c.lat IS NOT NULL
                                   THEN jsonb_set(f.ligne, '{9}', jsonb_build_array(round(c.lat, 5), round(c.lng, 5), 1))
                                   ELSE f.ligne END ORDER BY f.ordre)
               FROM dwh.fait_indice_acces_douar f
               LEFT JOIN dwh.correction_position c ON c.objet_type = 'douar' AND c.objet_code = f.code_douar
              WHERE f.publication_id = p.publication_id),
    'publication', jsonb_build_object('id', p.publication_id, 'publie_le', p.publie_le, 'source', p.source_donnees))
  FROM dwh.publication_indice p
  WHERE p.est_active
$$;

-- -----------------------------------------------------------------------------
-- 5. Vue de lecture : indice courant par douar (BI, chatbot, contrôles)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE VIEW mart.v_indice_acces_courant AS
SELECT f.code_douar, d.nom_ar, d.nom_fr, c.nom_fr AS commune_fr, f.indice,
       (ARRAY['Critique','Élevé','Modéré','Faible'])[f.niveau + 1] AS niveau,
       f.notes, f.distances_km, f.priorite, f.rang_priorite, f.est_estime, f.position_exacte,
       p.publication_id, p.publie_le
FROM dwh.fait_indice_acces_douar f
JOIN dwh.publication_indice p ON p.publication_id = f.publication_id AND p.est_active
LEFT JOIN dwh.dim_douar d ON d.code_douar = f.code_douar AND d.est_courant
LEFT JOIN dwh.dim_commune c ON c.commune_sk = d.commune_sk;

-- -----------------------------------------------------------------------------
-- Droits
-- -----------------------------------------------------------------------------
REVOKE ALL ON FUNCTION api.app_donnees() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION api.app_donnees() TO rl_backend, rl_chatbot;
GRANT ALL ON dwh.publication_indice, dwh.fait_indice_acces_douar TO rl_etl;
GRANT USAGE ON SEQUENCE dwh.publication_indice_publication_id_seq TO rl_etl;
GRANT EXECUTE ON FUNCTION dwh.sp_publier_indice(jsonb, jsonb, text) TO rl_etl;
GRANT SELECT ON mart.v_indice_acces_courant TO rl_backend, rl_bi;
