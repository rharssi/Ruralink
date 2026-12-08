-- =============================================================================
-- RURALINK DWH — 05 : Chargement staging -> DWH (idempotent, SCD2, géocodage)
-- Toutes les fonctions prennent un batch_id ; relancer avec le même batch
-- produit exactement le même état (UPSERT / comparaison de hash).
-- =============================================================================

-- Raccourci : lignes JSON d'un batch
CREATE OR REPLACE FUNCTION staging.lignes(p_batch bigint)
RETURNS SETOF jsonb LANGUAGE sql STABLE AS $$
  SELECT data FROM staging.raw_record WHERE batch_id = p_batch ORDER BY num_ligne
$$;

-- Code commune 'CC.MM' à partir du code douar HCP 13 chiffres (151 CC MM FFF DDD)
CREATE OR REPLACE FUNCTION dwh.fn_code_commune(p_code_douar text) RETURNS text
LANGUAGE sql IMMUTABLE AS $$ SELECT substr(p_code_douar,4,2) || '.' || substr(p_code_douar,6,2) $$;

-- Composante d'indice d'isolement (0..100)
CREATE OR REPLACE FUNCTION dwh.fn_idx(p_dist numeric, p_composante text) RETURNS numeric
LANGUAGE sql STABLE AS $$
  SELECT round(least(p_dist / seuil_km, 1) * 100, 1)
  FROM dwh.param_indice_isolement WHERE composante = p_composante AND p_dist IS NOT NULL
$$;

CREATE OR REPLACE FUNCTION dwh.fn_classe_isolement(p numeric) RETURNS text
LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE WHEN p IS NULL THEN NULL WHEN p < 25 THEN 'faible' WHEN p < 50 THEN 'moyen'
              WHEN p < 75 THEN 'fort' ELSE 'tres_fort' END
$$;

-- =============================================================================
-- 1. Communes (SCD1) — population_douars (arabe, codes) + rgph_communes (noms fr)
-- =============================================================================
CREATE OR REPLACE FUNCTION dwh.sp_load_communes(p_batch_pop bigint, p_batch_rgph bigint)
RETURNS integer LANGUAGE plpgsql AS $$
DECLARE v_n integer; t0 timestamptz := clock_timestamp();
BEGIN
  WITH pop AS (
    SELECT dwh.fn_code_commune(d->>'code_douar') AS code_commune,
           btrim(d->>'commune') AS nom_ar, btrim(d->>'cercle') AS cercle_ar, count(*) AS nb
    FROM staging.lignes(p_batch_pop) d
    GROUP BY 1,2,3
  ), rg AS (
    SELECT staging.norm_ar(d->>'commune_arabe') AS n, d->>'code_douar' AS code_rgph, btrim(d->>'commune') AS nom_fr
    FROM staging.lignes(p_batch_rgph) d
  )
  INSERT INTO dwh.dim_commune AS c (code_commune, code_hcp_rgph, nom_fr, nom_ar, cercle_ar, nb_douars, batch_id)
  SELECT pop.code_commune, rg.code_rgph, rg.nom_fr, pop.nom_ar, pop.cercle_ar, pop.nb, p_batch_pop
  FROM pop LEFT JOIN rg ON rg.n = staging.norm_ar(pop.nom_ar)
  ON CONFLICT (code_commune) DO UPDATE SET
     code_hcp_rgph = coalesce(EXCLUDED.code_hcp_rgph, c.code_hcp_rgph),
     nom_fr  = coalesce(EXCLUDED.nom_fr, c.nom_fr),
     nom_ar  = EXCLUDED.nom_ar, cercle_ar = EXCLUDED.cercle_ar, nb_douars = EXCLUDED.nb_douars,
     batch_id = EXCLUDED.batch_id, maj_le = now()
  WHERE (c.code_hcp_rgph, c.nom_fr, c.nom_ar, c.cercle_ar, c.nb_douars)
        IS DISTINCT FROM (coalesce(EXCLUDED.code_hcp_rgph, c.code_hcp_rgph), coalesce(EXCLUDED.nom_fr, c.nom_fr),
                          EXCLUDED.nom_ar, EXCLUDED.cercle_ar, EXCLUDED.nb_douars);
  GET DIAGNOSTICS v_n = ROW_COUNT;
  PERFORM meta.log('dim_commune', p_batch_pop, v_n, t0);
  RETURN v_n;
END $$;

-- =============================================================================
-- 2. Villages OSM (référentiel de coordonnées, SCD1)
-- =============================================================================
CREATE OR REPLACE FUNCTION dwh.sp_load_villages(p_batch bigint) RETURNS integer
LANGUAGE plpgsql AS $$
DECLARE v_n integer; t0 timestamptz := clock_timestamp();
BEGIN
  INSERT INTO dwh.ref_village_osm AS v (osm_id, nom, nom_fr, nom_ar, type, statut, position_fiable, wikidata, lat, lng, batch_id)
  SELECT d->>'osm_id', staging.nz(d->>'nom'), staging.nz(d->>'nom_fr'),
         coalesce(staging.nz(d->>'nom_ar'), staging.extraire_ar(d->>'nom')),
         staging.nz(d->>'type'), staging.nz(d->>'statut'),
         coalesce(d->>'statut','') NOT ILIKE '%inconnue%',
         staging.nz(d->>'wikidata'), staging.to_num(d->>'lat'), staging.to_num(d->>'lon'), p_batch
  FROM staging.lignes(p_batch) d
  WHERE staging.to_num(d->>'lat') IS NOT NULL AND staging.nz(d->>'osm_id') IS NOT NULL
  ON CONFLICT (osm_id) DO UPDATE SET
     nom = EXCLUDED.nom, nom_fr = EXCLUDED.nom_fr, nom_ar = EXCLUDED.nom_ar, type = EXCLUDED.type,
     statut = EXCLUDED.statut, position_fiable = EXCLUDED.position_fiable, wikidata = EXCLUDED.wikidata,
     lat = EXCLUDED.lat, lng = EXCLUDED.lng, batch_id = EXCLUDED.batch_id, maj_le = now()
  WHERE (v.nom, v.nom_fr, v.nom_ar, v.statut, v.lat, v.lng)
        IS DISTINCT FROM (EXCLUDED.nom, EXCLUDED.nom_fr, EXCLUDED.nom_ar, EXCLUDED.statut, EXCLUDED.lat, EXCLUDED.lng);
  GET DIAGNOSTICS v_n = ROW_COUNT;
  PERFORM meta.log('ref_village_osm', p_batch, v_n, t0);
  RETURN v_n;
END $$;

-- =============================================================================
-- 3. Infrastructures (SCD2) — écoles, santé, marchés, barrages
--    p_famille : on ne clôture que les absents de la même famille/source
-- =============================================================================
CREATE OR REPLACE FUNCTION dwh.sp_scd2_infrastructure(p_batch bigint, p_date date DEFAULT current_date,
                                                      p_cloturer_absents boolean DEFAULT true)
RETURNS integer LANGUAGE plpgsql AS $$
-- attend une table temporaire tmp_infra (code_source, categorie, famille, nom, nom_ar, type_source,
-- statut, attributs, doublon_possible, lat, lng, source_donnee)
DECLARE v_n integer := 0; v_x integer; v_familles text[];
BEGIN
  ALTER TABLE tmp_infra ADD COLUMN IF NOT EXISTS h text;
  -- corrections manuelles de position (Google Maps)
  UPDATE tmp_infra t SET lat = c.lat, lng = c.lng
    FROM dwh.correction_position c WHERE c.objet_type = 'infrastructure' AND c.objet_code = t.code_source;
  UPDATE tmp_infra SET h = md5(concat_ws('|', categorie, nom, nom_ar, type_source, statut, attributs::text,
                                         doublon_possible, lat, lng));
  SELECT array_agg(DISTINCT source_donnee) INTO v_familles FROM tmp_infra;

  -- a) même jour : mise à jour en place
  UPDATE dwh.dim_infrastructure d SET categorie = t.categorie, famille = t.famille, nom = t.nom, nom_ar = t.nom_ar,
         type_source = t.type_source, statut = t.statut, attributs = t.attributs, doublon_possible = t.doublon_possible,
         lat = t.lat, lng = t.lng, hash_attributs = t.h, batch_id = p_batch
    FROM tmp_infra t
   WHERE d.code_source = t.code_source AND d.est_courant AND d.hash_attributs <> t.h AND d.valide_du = p_date;
  GET DIAGNOSTICS v_x = ROW_COUNT; v_n := v_n + v_x;
  -- b) changement : clôture de l'ancienne version
  UPDATE dwh.dim_infrastructure d SET valide_au = p_date - 1, est_courant = false
    FROM tmp_infra t
   WHERE d.code_source = t.code_source AND d.est_courant AND d.hash_attributs <> t.h AND d.valide_du < p_date;
  -- c) absents de la source (même source_donnee) : clôture
  IF p_cloturer_absents THEN
    UPDATE dwh.dim_infrastructure d SET valide_au = greatest(p_date - 1, d.valide_du), est_courant = false
     WHERE d.est_courant AND d.source_donnee = ANY(v_familles)
       AND NOT EXISTS (SELECT 1 FROM tmp_infra t WHERE t.code_source = d.code_source);
  END IF;
  -- d) nouvelles versions
  INSERT INTO dwh.dim_infrastructure (code_source, categorie, famille, nom, nom_ar, type_source, statut, attributs,
         doublon_possible, lat, lng, source_donnee, hash_attributs, valide_du, batch_id)
  SELECT t.code_source, t.categorie, t.famille, t.nom, t.nom_ar, t.type_source, t.statut, t.attributs,
         t.doublon_possible, t.lat, t.lng, t.source_donnee, t.h,
         CASE WHEN EXISTS (SELECT 1 FROM dwh.dim_infrastructure x WHERE x.code_source = t.code_source)
              THEN p_date ELSE DATE '1900-01-01' END, p_batch
  FROM tmp_infra t
  WHERE NOT EXISTS (SELECT 1 FROM dwh.dim_infrastructure d WHERE d.code_source = t.code_source AND d.est_courant);
  GET DIAGNOSTICS v_x = ROW_COUNT; v_n := v_n + v_x;
  RETURN v_n;
END $$;

CREATE OR REPLACE FUNCTION dwh.sp_load_infra_osm(p_batch bigint, p_source text, p_date date DEFAULT current_date)
RETURNS integer LANGUAGE plpgsql AS $$
-- p_source : 'ecoles_osm' | 'sante_osm' | 'marches_osm'
DECLARE v_n integer; t0 timestamptz := clock_timestamp();
BEGIN
  DROP TABLE IF EXISTS tmp_infra;
  CREATE TEMP TABLE tmp_infra AS
  SELECT d->>'osm_id' AS code_source,
         CASE p_source
           WHEN 'ecoles_osm' THEN CASE d->>'type' WHEN 'école primaire' THEN 'ecole_primaire'
                                   WHEN 'collège' THEN 'college' WHEN 'lycée' THEN 'lycee' ELSE 'ecole' END
           WHEN 'sante_osm'  THEN CASE WHEN d->>'type' ILIKE 'hôpital psy%' THEN 'hopital_specialise'
                                   WHEN d->>'type' ILIKE 'hôpital%' THEN 'hopital'
                                   WHEN d->>'type' ILIKE 'cabinet%' THEN 'cabinet_medical' ELSE 'centre_sante' END
           ELSE CASE WHEN d->>'type' ILIKE 'marché urbain%' THEN 'marche_urbain' ELSE 'souk' END
         END AS categorie,
         CASE p_source WHEN 'ecoles_osm' THEN 'education' WHEN 'sante_osm' THEN 'sante' ELSE 'marche' END AS famille,
         staging.nz(d->>'nom') AS nom,
         coalesce(staging.nz(d->>'nom_ar'), staging.extraire_ar(d->>'nom')) AS nom_ar,
         staging.nz(d->>'type') AS type_source, staging.nz(d->>'statut') AS statut,
         jsonb_strip_nulls(jsonb_build_object('commune', staging.nz(d->>'commune'),
                                              'source_verification', staging.nz(d->>'source_verification'))) AS attributs,
         staging.nz(d->>'doublon_possible') IS NOT NULL AS doublon_possible,
         staging.to_num(d->>'lat') AS lat, staging.to_num(d->>'lon') AS lng,
         p_source AS source_donnee
  FROM staging.lignes(p_batch) d
  WHERE staging.nz(d->>'osm_id') IS NOT NULL;

  -- Le fichier source marque tout le groupe : on garde le 1er point de chaque groupe (300 m)
  UPDATE tmp_infra a SET doublon_possible = false
   WHERE a.doublon_possible
     AND NOT EXISTS (SELECT 1 FROM tmp_infra b WHERE b.categorie = a.categorie AND b.code_source < a.code_source
                       AND ST_DWithin(ST_MakePoint(a.lng,a.lat)::geography, ST_MakePoint(b.lng,b.lat)::geography, 300));

  -- Doublons probables : même catégorie, < 80 m et nom identique/similaire ou absent
  -- (ex. 3 points « Hôpital Mohammed V » / « Hopital Mohamed V »)
  UPDATE tmp_infra a SET doublon_possible = true
   WHERE EXISTS (SELECT 1 FROM tmp_infra b
                  WHERE b.code_source <> a.code_source AND b.categorie = a.categorie
                    AND b.code_source < a.code_source
                    AND (staging.norm_lat(a.nom) = staging.norm_lat(b.nom)
                         OR similarity(coalesce(staging.norm_lat(a.nom),''), coalesce(staging.norm_lat(b.nom),'')) > 0.6
                         OR a.nom IS NULL OR b.nom IS NULL)
                    AND ST_DWithin(ST_MakePoint(a.lng,a.lat)::geography, ST_MakePoint(b.lng,b.lat)::geography, 80));

  v_n := dwh.sp_scd2_infrastructure(p_batch, p_date);
  PERFORM meta.log('dim_infrastructure:' || p_source, p_batch, v_n, t0);
  RETURN v_n;
END $$;

-- Barrages : fiche projet (hydro_relief_barrages) + état (hydrographie_barrages)
CREATE OR REPLACE FUNCTION dwh.sp_load_barrages(p_batch_projets bigint, p_batch_etat bigint,
                                               p_date date DEFAULT current_date)
RETURNS integer LANGUAGE plpgsql AS $$
DECLARE v_n integer; t0 timestamptz := clock_timestamp();
BEGIN
  DROP TABLE IF EXISTS tmp_infra;
  CREATE TEMP TABLE tmp_infra AS
  WITH p AS (
    SELECT btrim(d->>'barrage') AS nom, d FROM staging.lignes(p_batch_projets) d
  ), e AS (
    SELECT btrim(d->>'nom_du_barrage') AS nom, d FROM staging.lignes(p_batch_etat) d
  ), u AS (
    SELECT coalesce(p.nom, e.nom) AS nom, p.d AS dp, e.d AS de
    FROM p FULL JOIN e ON staging.norm_lat(p.nom) = staging.norm_lat(e.nom)
  )
  SELECT 'BARRAGE:' || staging.norm_lat(u.nom) AS code_source, 'barrage'::text AS categorie,
         'hydraulique'::text AS famille, u.nom, NULL::text AS nom_ar,
         'barrage'::text AS type_source,
         coalesce(staging.nz(u.dp->>'statut'), CASE WHEN u.de IS NOT NULL THEN 'En service' END) AS statut,
         jsonb_strip_nulls(jsonb_build_object(
            'capacite_mm3', coalesce(staging.to_num(u.de->>'capacite_totale_mm3'), staging.to_num(u.dp->>'capacite_millions_m3')),
            'cout_millions_dh', staging.to_num(u.dp->>'cout_millions_dh'),
            'mise_en_service', staging.nz(u.dp->>'mise_en_service_prevue'),
            'oued', coalesce(staging.nz(u.de->>'oued_capte'), staging.nz(u.dp->>'cours_d_eau_bassin')),
            'usage', staging.nz(u.de->>'usage_principal'),
            'province_administrative', staging.nz(u.de->>'province_administrative'),
            'remarque', staging.nz(u.dp->>'remarque'),
            'sources', concat_ws(' ; ', staging.nz(u.dp->>'source'), staging.nz(u.de->>'source')))) AS attributs,
         false AS doublon_possible,
         NULL::numeric AS lat, NULL::numeric AS lng,          -- non fournis : cf. dwh.correction_position
         'barrages'::text AS source_donnee
  FROM u;

  v_n := dwh.sp_scd2_infrastructure(coalesce(p_batch_projets, p_batch_etat), p_date);

  -- État de remplissage (snapshot daté)
  INSERT INTO dwh.fait_etat_barrage AS f (infra_sk, date_key, source_donnee, capacite_mm3, volume_mm3,
                                          taux_remplissage_pct, batch_id)
  SELECT i.infra_sk, dwh.fn_date_key(p_date), 'hydrographie_barrages',
         staging.to_num(d->>'capacite_totale_mm3'), staging.to_num(d->>'volume_stocke_mm3'),
         staging.to_num(d->>'taux_de_remplissage'), p_batch_etat
  FROM staging.lignes(p_batch_etat) d
  JOIN dwh.dim_infrastructure i ON i.code_source = 'BARRAGE:' || staging.norm_lat(btrim(d->>'nom_du_barrage')) AND i.est_courant
  ON CONFLICT (infra_sk, date_key, source_donnee) DO UPDATE SET
     capacite_mm3 = EXCLUDED.capacite_mm3, volume_mm3 = EXCLUDED.volume_mm3,
     taux_remplissage_pct = EXCLUDED.taux_remplissage_pct, batch_id = EXCLUDED.batch_id, maj_le = now();

  PERFORM meta.log('dim_infrastructure:barrages', p_batch_projets, v_n, t0);
  RETURN v_n;
END $$;

-- =============================================================================
-- 4. Géocodage des douars (les données HCP n'ont pas de coordonnées)
--    Cascade : manuel > OSM exact unique > OSM exact le plus proche de la commune
--              > OSM flou (trigram + proximité) > centroïde de commune
-- =============================================================================
CREATE OR REPLACE FUNCTION dwh.sp_geocoder_douars(p_batch_pop bigint) RETURNS integer
LANGUAGE plpgsql AS $$
DECLARE
  t0 timestamptz := clock_timestamp();
  v_rayon numeric := meta.param_num('geocodage_rayon_commune_km') * 1000;
  v_seuil numeric := meta.param_num('geocodage_seuil_trgm');
  v_n integer;
BEGIN
  DROP TABLE IF EXISTS tmp_geo;
  CREATE TEMP TABLE tmp_geo AS
  SELECT d->>'code_douar' AS code_douar, dwh.fn_code_commune(d->>'code_douar') AS code_commune,
         staging.norm_ar(d->>'nom_douar') AS n,
         NULL::numeric AS lat, NULL::numeric AS lng, NULL::text AS methode, NULL::numeric AS confiance,
         NULL::text AS osm_id, NULL::numeric AS similarite
  FROM staging.lignes(p_batch_pop) d;
  CREATE INDEX ON tmp_geo (n);

  -- (0) corrections manuelles
  UPDATE tmp_geo g SET lat = c.lat, lng = c.lng, methode = 'manuel', confiance = 1.0
    FROM dwh.correction_position c WHERE c.objet_type = 'douar' AND c.objet_code = g.code_douar;

  -- (1) correspondance exacte et unique sur le nom arabe normalisé
  WITH c AS (
    SELECT g.code_douar, min(v.osm_id) AS osm_id, count(*) AS nb, bool_and(v.position_fiable) AS fiable
    FROM tmp_geo g JOIN dwh.ref_village_osm v ON v.nom_ar_norm = g.n
    WHERE g.methode IS NULL GROUP BY g.code_douar
  )
  UPDATE tmp_geo g SET osm_id = c.osm_id, lat = v.lat, lng = v.lng, methode = 'osm_exact_unique',
         confiance = CASE WHEN c.fiable THEN 0.90 ELSE 0.60 END, similarite = 1
    FROM c JOIN dwh.ref_village_osm v ON v.osm_id = c.osm_id
   WHERE g.code_douar = c.code_douar AND c.nb = 1;

  -- (2) centroïde robuste (médiane géométrique) par commune à partir des matchs uniques fiables
  DROP TABLE IF EXISTS tmp_centre;
  CREATE TEMP TABLE tmp_centre AS
  SELECT code_commune,
         ST_GeometricMedian(ST_Collect(ST_SetSRID(ST_MakePoint(lng,lat),4326)))::geography AS geom
  FROM tmp_geo WHERE methode IN ('osm_exact_unique','manuel') AND confiance >= 0.9
  GROUP BY code_commune;

  -- (2b) homonymes lointains : un match unique à > rayon du centre de sa commune est rejeté
  UPDATE tmp_geo g SET lat = NULL, lng = NULL, methode = NULL, confiance = NULL, osm_id = NULL, similarite = NULL
    FROM tmp_centre c
   WHERE g.code_commune = c.code_commune AND g.methode = 'osm_exact_unique'
     AND NOT ST_DWithin(ST_SetSRID(ST_MakePoint(g.lng,g.lat),4326)::geography, c.geom, v_rayon);

  -- recalcul du centre après rejet
  DROP TABLE IF EXISTS tmp_centre;
  CREATE TEMP TABLE tmp_centre AS
  SELECT code_commune,
         ST_GeometricMedian(ST_Collect(ST_SetSRID(ST_MakePoint(lng,lat),4326)))::geography AS geom
  FROM tmp_geo WHERE methode IN ('osm_exact_unique','manuel') AND confiance >= 0.9
  GROUP BY code_commune;

  -- (2c) un même village OSM attribué à des douars de COMMUNES DIFFÉRENTES (homonymes) :
  --      on le garde pour le douar dont la commune est la plus proche, les autres repassent
  --      dans la cascade (et ne pourront plus reprendre ce village)
  UPDATE tmp_geo g SET lat = NULL, lng = NULL, methode = NULL, confiance = NULL, osm_id = NULL, similarite = NULL
    FROM (
      SELECT g1.code_douar
      FROM tmp_geo g1 JOIN tmp_centre c1 ON c1.code_commune = g1.code_commune
      WHERE g1.osm_id IS NOT NULL AND g1.methode <> 'manuel'
        AND EXISTS (
          SELECT 1 FROM tmp_geo g2 JOIN tmp_centre c2 ON c2.code_commune = g2.code_commune
          WHERE g2.osm_id = g1.osm_id AND g2.code_commune <> g1.code_commune
            AND ST_Distance(c2.geom, ST_SetSRID(ST_MakePoint(g2.lng,g2.lat),4326)::geography)
              < ST_Distance(c1.geom, ST_SetSRID(ST_MakePoint(g1.lng,g1.lat),4326)::geography))
    ) x
   WHERE g.code_douar = x.code_douar;

  -- (3) plusieurs homonymes exacts : on garde le plus proche du centre de la commune
  UPDATE tmp_geo g SET osm_id = b.osm_id, lat = b.lat, lng = b.lng, methode = 'osm_exact_proche',
         confiance = 0.75, similarite = 1
    FROM (
      SELECT DISTINCT ON (g2.code_douar) g2.code_douar, v.osm_id, v.lat, v.lng
      FROM tmp_geo g2
      JOIN tmp_centre c ON c.code_commune = g2.code_commune
      JOIN dwh.ref_village_osm v ON v.nom_ar_norm = g2.n AND ST_DWithin(v.geom, c.geom, v_rayon)
      WHERE g2.methode IS NULL
        AND NOT EXISTS (SELECT 1 FROM tmp_geo x WHERE x.osm_id = v.osm_id AND x.code_commune <> g2.code_commune)
      ORDER BY g2.code_douar, v.geom <-> c.geom
    ) b
   WHERE g.code_douar = b.code_douar;

  -- (4) correspondance floue (trigram) dans le rayon de la commune
  PERFORM set_limit(v_seuil::real);
  UPDATE tmp_geo g SET osm_id = b.osm_id, lat = b.lat, lng = b.lng, methode = 'osm_flou',
         confiance = round(0.30 + 0.40 * b.sim, 2), similarite = round(b.sim, 3)
    FROM (
      SELECT DISTINCT ON (g2.code_douar) g2.code_douar, v.osm_id, v.lat, v.lng,
             similarity(v.nom_ar_norm, g2.n)::numeric AS sim
      FROM tmp_geo g2
      JOIN tmp_centre c ON c.code_commune = g2.code_commune
      JOIN dwh.ref_village_osm v ON v.nom_ar_norm % g2.n AND ST_DWithin(v.geom, c.geom, v_rayon)
      WHERE g2.methode IS NULL
        AND NOT EXISTS (SELECT 1 FROM tmp_geo x WHERE x.osm_id = v.osm_id AND x.code_commune <> g2.code_commune)
      ORDER BY g2.code_douar, similarity(v.nom_ar_norm, g2.n) DESC, v.geom <-> c.geom
    ) b
   WHERE g.code_douar = b.code_douar;

  -- (5) repli : centre de la commune
  UPDATE tmp_geo g SET lat = ST_Y(c.geom::geometry), lng = ST_X(c.geom::geometry),
         methode = 'centroide_commune', confiance = 0.20
    FROM tmp_centre c WHERE g.code_commune = c.code_commune AND g.methode IS NULL;
  UPDATE tmp_geo SET methode = 'non_localise', confiance = 0 WHERE methode IS NULL;

  -- Persistance
  INSERT INTO dwh.douar_geocodage AS x (code_douar, lat, lng, methode, confiance, osm_id, similarite, calcule_le)
  SELECT code_douar, round(lat,6), round(lng,6), methode, confiance, osm_id, similarite, now() FROM tmp_geo
  ON CONFLICT (code_douar) DO UPDATE SET lat = EXCLUDED.lat, lng = EXCLUDED.lng, methode = EXCLUDED.methode,
     confiance = EXCLUDED.confiance, osm_id = EXCLUDED.osm_id, similarite = EXCLUDED.similarite, calcule_le = now()
  WHERE (x.lat, x.lng, x.methode, x.osm_id) IS DISTINCT FROM (EXCLUDED.lat, EXCLUDED.lng, EXCLUDED.methode, EXCLUDED.osm_id);

  -- Centroïdes des communes (pour la carte)
  UPDATE dwh.dim_commune dc SET centroide_lat = round(ST_Y(c.geom::geometry)::numeric, 6),
                                centroide_lng = round(ST_X(c.geom::geometry)::numeric, 6), maj_le = now()
    FROM tmp_centre c WHERE dc.code_commune = c.code_commune
     AND (dc.centroide_lat, dc.centroide_lng) IS DISTINCT FROM
         (round(ST_Y(c.geom::geometry)::numeric, 6), round(ST_X(c.geom::geometry)::numeric, 6));

  SELECT count(*) INTO v_n FROM tmp_geo WHERE methode NOT IN ('centroide_commune','non_localise');
  PERFORM meta.log('geocodage_douars', p_batch_pop, v_n, t0,
                   (SELECT string_agg(methode || '=' || nb, ', ' ORDER BY methode)
                      FROM (SELECT methode, count(*) nb FROM tmp_geo GROUP BY 1) s));
  RETURN v_n;
END $$;

-- =============================================================================
-- 5. dim_douar (SCD2)
-- =============================================================================
CREATE OR REPLACE FUNCTION dwh.sp_load_dim_douar(p_batch_pop bigint, p_date date DEFAULT current_date)
RETURNS integer LANGUAGE plpgsql AS $$
DECLARE v_n integer := 0; v_x integer; t0 timestamptz := clock_timestamp();
        v_ref geography := ST_SetSRID(ST_MakePoint(meta.param_num('chefchaouen_lng'),
                                                   meta.param_num('chefchaouen_lat')),4326)::geography;
BEGIN
  -- registre des clés naturelles (cible des FK applicatives)
  INSERT INTO ref.douar (code_douar)
  SELECT DISTINCT d->>'code_douar' FROM staging.lignes(p_batch_pop) d
  ON CONFLICT DO NOTHING;

  DROP TABLE IF EXISTS tmp_douar;
  CREATE TEMP TABLE tmp_douar AS
  SELECT d->>'code_douar' AS code_douar, btrim(d->>'nom_douar') AS nom_ar, v.nom_fr,
         CASE btrim(d->>'type_douar') WHEN 'دوار مجمع' THEN 'groupé' WHEN 'دوار مجزأ' THEN 'fragmenté'
              WHEN 'دوار مشتت' THEN 'dispersé' ELSE btrim(d->>'type_douar') END AS type_douar,
         btrim(d->>'type_douar') AS type_douar_ar, btrim(d->>'fraction') AS fraction_ar,
         btrim(d->>'cercle') AS cercle_ar, c.commune_sk, c.code_commune,
         g.lat, g.lng, g.methode, g.confiance, g.osm_id,
         CASE WHEN g.lat IS NOT NULL THEN
           round((ST_Distance(ST_SetSRID(ST_MakePoint(g.lng,g.lat),4326)::geography, v_ref) / 1000)::numeric, 2) END AS dist_cc
  FROM staging.lignes(p_batch_pop) d
  JOIN dwh.dim_commune c ON c.code_commune = dwh.fn_code_commune(d->>'code_douar')
  LEFT JOIN dwh.douar_geocodage g ON g.code_douar = d->>'code_douar'
  LEFT JOIN dwh.ref_village_osm v ON v.osm_id = g.osm_id;

  ALTER TABLE tmp_douar ADD COLUMN h text;
  UPDATE tmp_douar SET h = md5(concat_ws('|', nom_ar, nom_fr, type_douar_ar, fraction_ar, cercle_ar,
                                         commune_sk, lat, lng, methode));

  -- a) même jour => mise à jour en place
  UPDATE dwh.dim_douar d SET nom_ar = t.nom_ar, nom_fr = t.nom_fr, type_douar = t.type_douar,
         type_douar_ar = t.type_douar_ar, fraction_ar = t.fraction_ar, cercle_ar = t.cercle_ar,
         commune_sk = t.commune_sk, code_commune = t.code_commune, lat = t.lat, lng = t.lng,
         geocodage_methode = t.methode, geocodage_confiance = t.confiance, osm_id_village = t.osm_id,
         distance_chefchaouen_km = t.dist_cc, hash_attributs = t.h, batch_id = p_batch_pop
    FROM tmp_douar t
   WHERE d.code_douar = t.code_douar AND d.est_courant AND d.hash_attributs <> t.h AND d.valide_du = p_date;
  GET DIAGNOSTICS v_x = ROW_COUNT; v_n := v_n + v_x;

  -- b) attribut historisé modifié => clôture
  UPDATE dwh.dim_douar d SET valide_au = p_date - 1, est_courant = false
    FROM tmp_douar t
   WHERE d.code_douar = t.code_douar AND d.est_courant AND d.hash_attributs <> t.h AND d.valide_du < p_date;

  -- c) nouvelle version (ou première version, valide depuis 1900 pour rattacher l'historique)
  INSERT INTO dwh.dim_douar (code_douar, nom_ar, nom_fr, type_douar, type_douar_ar, fraction_ar, cercle_ar,
         commune_sk, code_commune, lat, lng, geocodage_methode, geocodage_confiance, osm_id_village,
         distance_chefchaouen_km, hash_attributs, valide_du, batch_id)
  SELECT t.code_douar, t.nom_ar, t.nom_fr, t.type_douar, t.type_douar_ar, t.fraction_ar, t.cercle_ar,
         t.commune_sk, t.code_commune, t.lat, t.lng, t.methode, t.confiance, t.osm_id, t.dist_cc, t.h,
         CASE WHEN EXISTS (SELECT 1 FROM dwh.dim_douar x WHERE x.code_douar = t.code_douar)
              THEN p_date ELSE DATE '1900-01-01' END, p_batch_pop
  FROM tmp_douar t
  WHERE NOT EXISTS (SELECT 1 FROM dwh.dim_douar d WHERE d.code_douar = t.code_douar AND d.est_courant);
  GET DIAGNOSTICS v_x = ROW_COUNT; v_n := v_n + v_x;

  PERFORM meta.log('dim_douar', p_batch_pop, v_n, t0);
  RETURN v_n;
END $$;

-- =============================================================================
-- 6. Faits population & accessibilité (RGPH 2024) + marché le plus proche (PostGIS)
-- =============================================================================
CREATE OR REPLACE FUNCTION dwh.sp_load_fait_population(p_batch_pop bigint, p_millesime smallint DEFAULT 2024)
RETURNS integer LANGUAGE plpgsql AS $$
DECLARE v_n integer; t0 timestamptz := clock_timestamp();
BEGIN
  INSERT INTO dwh.fait_population_douar AS f (douar_sk, millesime, population, menages, batch_id)
  SELECT dwh.fn_douar_sk(d->>'code_douar', make_date(p_millesime, 9, 1)), p_millesime,
         staging.to_int(d->>'population'), staging.to_int(d->>'nombre_menages'), p_batch_pop
  FROM staging.lignes(p_batch_pop) d
  ON CONFLICT (douar_sk, millesime) DO UPDATE SET population = EXCLUDED.population, menages = EXCLUDED.menages,
     batch_id = EXCLUDED.batch_id, maj_le = now()
  WHERE (f.population, f.menages) IS DISTINCT FROM (EXCLUDED.population, EXCLUDED.menages);
  GET DIAGNOSTICS v_n = ROW_COUNT;
  PERFORM meta.log('fait_population_douar', p_batch_pop, v_n, t0);
  RETURN v_n;
END $$;

-- Calcule les indices pour une ligne de fait (utilisé après tout chargement de distances)
CREATE OR REPLACE FUNCTION dwh.sp_calcul_indices(p_date_key integer, p_source text) RETURNS integer
LANGUAGE plpgsql AS $$
DECLARE v_n integer;
BEGIN
  UPDATE dwh.fait_accessibilite_douar f SET
     idx_route         = dwh.fn_idx(dist_route_goudronnee_km, 'route_goudronnee'),
     idx_ecole         = dwh.fn_idx(dist_ecole_primaire_km,   'ecole_primaire'),
     idx_college_lycee = dwh.fn_idx(dist_college_lycee_km,    'college_lycee'),
     idx_sante         = dwh.fn_idx(dist_centre_sante_km,     'centre_sante'),
     idx_marche        = dwh.fn_idx(dist_marche_km,           'marche'),
     version_indice    = (SELECT max(version) FROM dwh.param_indice_isolement)
   WHERE f.date_mesure_key = p_date_key AND f.source_mesure = p_source;

  UPDATE dwh.fait_accessibilite_douar f SET
     indice_isolement = s.idx, classe_isolement = dwh.fn_classe_isolement(s.idx)
    FROM (
      SELECT f2.douar_sk,
             round(sum(p.poids * x.v) / nullif(sum(p.poids) FILTER (WHERE x.v IS NOT NULL), 0), 1) AS idx
      FROM dwh.fait_accessibilite_douar f2
      CROSS JOIN LATERAL (VALUES ('route_goudronnee', f2.idx_route), ('ecole_primaire', f2.idx_ecole),
                                 ('college_lycee', f2.idx_college_lycee), ('centre_sante', f2.idx_sante),
                                 ('marche', f2.idx_marche)) x(c, v)
      JOIN dwh.param_indice_isolement p ON p.composante = x.c
      WHERE f2.date_mesure_key = p_date_key AND f2.source_mesure = p_source
      GROUP BY f2.douar_sk
    ) s
   WHERE f.douar_sk = s.douar_sk AND f.date_mesure_key = p_date_key AND f.source_mesure = p_source;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN v_n;
END $$;

CREATE OR REPLACE FUNCTION dwh.sp_load_fait_accessibilite_hcp(p_batch_pop bigint,
                                                             p_date_mesure date DEFAULT DATE '2024-09-01')
RETURNS integer LANGUAGE plpgsql AS $$
DECLARE v_n integer; t0 timestamptz := clock_timestamp();
        v_key integer := dwh.fn_date_key(p_date_mesure);
        v_detour numeric := meta.param_num('facteur_detour_route');
BEGIN
  DROP TABLE IF EXISTS tmp_acc;
  CREATE TEMP TABLE tmp_acc AS
  SELECT d->>'code_douar' AS code_douar, dwh.fn_code_commune(d->>'code_douar') AS cc,
         staging.to_num(d->>'distance_route_goudronnee_km')  AS r_goud,
         staging.to_num(d->>'distance_route_carrossable_km') AS r_carr,
         staging.to_num(d->>'distance_ecole_primaire_km')    AS ecole,
         staging.to_num(d->>'distance_college_km')           AS college,
         staging.to_num(d->>'distance_lycee_km')             AS lycee,
         staging.to_num(d->>'distance_centre_sante_km')      AS sante
  FROM staging.lignes(p_batch_pop) d;

  -- Imputation des distances manquantes par la médiane de la commune (tracée)
  ALTER TABLE tmp_acc ADD COLUMN imputees text[] NOT NULL DEFAULT '{}';
  WITH med AS (
    SELECT cc,
      percentile_cont(0.5) WITHIN GROUP (ORDER BY r_goud)  AS r_goud,
      percentile_cont(0.5) WITHIN GROUP (ORDER BY r_carr)  AS r_carr,
      percentile_cont(0.5) WITHIN GROUP (ORDER BY ecole)   AS ecole,
      percentile_cont(0.5) WITHIN GROUP (ORDER BY college) AS college,
      percentile_cont(0.5) WITHIN GROUP (ORDER BY lycee)   AS lycee,
      percentile_cont(0.5) WITHIN GROUP (ORDER BY sante)   AS sante
    FROM tmp_acc GROUP BY cc
  )
  UPDATE tmp_acc a SET
    imputees = array_remove(ARRAY[
       CASE WHEN a.r_goud  IS NULL THEN 'route_goudronnee' END, CASE WHEN a.r_carr IS NULL THEN 'route_carrossable' END,
       CASE WHEN a.ecole   IS NULL THEN 'ecole_primaire' END,  CASE WHEN a.college IS NULL THEN 'college' END,
       CASE WHEN a.lycee   IS NULL THEN 'lycee' END,           CASE WHEN a.sante IS NULL THEN 'centre_sante' END], NULL),
    r_goud = coalesce(a.r_goud, m.r_goud), r_carr = coalesce(a.r_carr, m.r_carr),
    ecole = coalesce(a.ecole, m.ecole), college = coalesce(a.college, m.college),
    lycee = coalesce(a.lycee, m.lycee), sante = coalesce(a.sante, m.sante)
  FROM med m WHERE m.cc = a.cc;

  INSERT INTO dwh.fait_accessibilite_douar AS f (douar_sk, date_mesure_key, source_mesure,
     dist_route_goudronnee_km, dist_route_carrossable_km, dist_ecole_primaire_km, dist_college_km, dist_lycee_km,
     dist_college_lycee_km, dist_centre_sante_km, dist_marche_km,
     infra_ecole_sk, infra_college_lycee_sk, infra_sante_sk, infra_marche_sk,
     est_impute, colonnes_imputees, batch_id)
  SELECT dd.douar_sk, v_key, 'HCP_RGPH2024',
         round(a.r_goud,3), round(a.r_carr,3), round(a.ecole,3), round(a.college,3), round(a.lycee,3),
         round(least(a.college, a.lycee),3), round(a.sante,3),
         -- Marché : non fourni par le HCP => distance au souk/marché OSM le plus proche × facteur de détour
         round((mk.dist_m / 1000 * v_detour)::numeric, 3),
         ec.infra_sk, cl.infra_sk, sa.infra_sk, mk.infra_sk,
         cardinality(a.imputees) > 0, nullif(a.imputees, '{}'), p_batch_pop
  FROM tmp_acc a
  JOIN dwh.dim_douar dd ON dd.douar_sk = dwh.fn_douar_sk(a.code_douar, p_date_mesure)
  LEFT JOIN LATERAL (SELECT i.infra_sk, ST_Distance(i.geom, dd.geom) dist_m FROM dwh.dim_infrastructure i
                     WHERE i.est_courant AND i.famille = 'marche' AND i.geom IS NOT NULL AND dd.geom IS NOT NULL
                     ORDER BY i.geom <-> dd.geom LIMIT 1) mk ON true
  LEFT JOIN LATERAL (SELECT i.infra_sk FROM dwh.dim_infrastructure i
                     WHERE i.est_courant AND i.categorie IN ('ecole_primaire','ecole') AND dd.geom IS NOT NULL
                     ORDER BY i.geom <-> dd.geom LIMIT 1) ec ON true
  LEFT JOIN LATERAL (SELECT i.infra_sk FROM dwh.dim_infrastructure i
                     WHERE i.est_courant AND i.categorie IN ('college','lycee') AND dd.geom IS NOT NULL
                     ORDER BY i.geom <-> dd.geom LIMIT 1) cl ON true
  LEFT JOIN LATERAL (SELECT i.infra_sk FROM dwh.dim_infrastructure i
                     WHERE i.est_courant AND i.categorie IN ('centre_sante','hopital') AND dd.geom IS NOT NULL
                     ORDER BY i.geom <-> dd.geom LIMIT 1) sa ON true
  ON CONFLICT (douar_sk, date_mesure_key, source_mesure) DO UPDATE SET
     dist_route_goudronnee_km = EXCLUDED.dist_route_goudronnee_km, dist_route_carrossable_km = EXCLUDED.dist_route_carrossable_km,
     dist_ecole_primaire_km = EXCLUDED.dist_ecole_primaire_km, dist_college_km = EXCLUDED.dist_college_km,
     dist_lycee_km = EXCLUDED.dist_lycee_km, dist_college_lycee_km = EXCLUDED.dist_college_lycee_km,
     dist_centre_sante_km = EXCLUDED.dist_centre_sante_km, dist_marche_km = EXCLUDED.dist_marche_km,
     infra_ecole_sk = EXCLUDED.infra_ecole_sk, infra_college_lycee_sk = EXCLUDED.infra_college_lycee_sk,
     infra_sante_sk = EXCLUDED.infra_sante_sk, infra_marche_sk = EXCLUDED.infra_marche_sk,
     est_impute = EXCLUDED.est_impute, colonnes_imputees = EXCLUDED.colonnes_imputees,
     batch_id = EXCLUDED.batch_id, maj_le = now();
  GET DIAGNOSTICS v_n = ROW_COUNT;

  PERFORM dwh.sp_calcul_indices(v_key, 'HCP_RGPH2024');
  PERFORM meta.log('fait_accessibilite_douar:HCP', p_batch_pop, v_n, t0);
  RETURN v_n;
END $$;

-- Chargement générique de nouvelles mesures (pipeline externe : OSRM, Google Routes...)
-- Source : staging rows {code_douar, date_mesure, source_mesure, dist_*_km, tps_*_min}
CREATE OR REPLACE FUNCTION dwh.sp_load_fait_accessibilite_externe(p_batch bigint) RETURNS integer
LANGUAGE plpgsql AS $$
DECLARE v_n integer; r record; t0 timestamptz := clock_timestamp();
BEGIN
  INSERT INTO dwh.fait_accessibilite_douar AS f (douar_sk, date_mesure_key, source_mesure,
     dist_route_goudronnee_km, dist_ecole_primaire_km, dist_college_km, dist_lycee_km, dist_college_lycee_km,
     dist_centre_sante_km, dist_marche_km, tps_ecole_min, tps_college_lycee_min, tps_centre_sante_min,
     tps_marche_min, batch_id)
  SELECT dwh.fn_douar_sk(d->>'code_douar', (d->>'date_mesure')::date),
         dwh.fn_date_key((d->>'date_mesure')::date), d->>'source_mesure',
         staging.to_num(d->>'dist_route_goudronnee_km'), staging.to_num(d->>'dist_ecole_primaire_km'),
         staging.to_num(d->>'dist_college_km'), staging.to_num(d->>'dist_lycee_km'),
         least(staging.to_num(d->>'dist_college_km'), staging.to_num(d->>'dist_lycee_km')),
         staging.to_num(d->>'dist_centre_sante_km'), staging.to_num(d->>'dist_marche_km'),
         staging.to_num(d->>'tps_ecole_min'), staging.to_num(d->>'tps_college_lycee_min'),
         staging.to_num(d->>'tps_centre_sante_min'), staging.to_num(d->>'tps_marche_min'), p_batch
  FROM staging.lignes(p_batch) d
  WHERE dwh.fn_douar_sk(d->>'code_douar', (d->>'date_mesure')::date) IS NOT NULL
  ON CONFLICT (douar_sk, date_mesure_key, source_mesure) DO UPDATE SET
     dist_route_goudronnee_km = coalesce(EXCLUDED.dist_route_goudronnee_km, f.dist_route_goudronnee_km),
     dist_ecole_primaire_km = coalesce(EXCLUDED.dist_ecole_primaire_km, f.dist_ecole_primaire_km),
     dist_college_km = coalesce(EXCLUDED.dist_college_km, f.dist_college_km),
     dist_lycee_km = coalesce(EXCLUDED.dist_lycee_km, f.dist_lycee_km),
     dist_college_lycee_km = coalesce(EXCLUDED.dist_college_lycee_km, f.dist_college_lycee_km),
     dist_centre_sante_km = coalesce(EXCLUDED.dist_centre_sante_km, f.dist_centre_sante_km),
     dist_marche_km = coalesce(EXCLUDED.dist_marche_km, f.dist_marche_km),
     tps_ecole_min = coalesce(EXCLUDED.tps_ecole_min, f.tps_ecole_min),
     tps_college_lycee_min = coalesce(EXCLUDED.tps_college_lycee_min, f.tps_college_lycee_min),
     tps_centre_sante_min = coalesce(EXCLUDED.tps_centre_sante_min, f.tps_centre_sante_min),
     tps_marche_min = coalesce(EXCLUDED.tps_marche_min, f.tps_marche_min),
     batch_id = EXCLUDED.batch_id, maj_le = now();
  GET DIAGNOSTICS v_n = ROW_COUNT;

  -- Une mesure externe est souvent partielle (ex. seulement les temps vers la santé) :
  -- on complète chaque nouveau snapshot avec la mesure précédente du douar (report tracé),
  -- pour que le « dernier snapshot » reste complet et l'indice comparable.
  UPDATE dwh.fait_accessibilite_douar f SET
     dist_route_goudronnee_km  = coalesce(f.dist_route_goudronnee_km,  p.dist_route_goudronnee_km),
     dist_route_carrossable_km = coalesce(f.dist_route_carrossable_km, p.dist_route_carrossable_km),
     dist_ecole_primaire_km    = coalesce(f.dist_ecole_primaire_km,    p.dist_ecole_primaire_km),
     dist_college_km           = coalesce(f.dist_college_km,           p.dist_college_km),
     dist_lycee_km             = coalesce(f.dist_lycee_km,             p.dist_lycee_km),
     dist_college_lycee_km     = coalesce(f.dist_college_lycee_km,     p.dist_college_lycee_km),
     dist_centre_sante_km      = coalesce(f.dist_centre_sante_km,      p.dist_centre_sante_km),
     dist_marche_km            = coalesce(f.dist_marche_km,            p.dist_marche_km),
     infra_ecole_sk = coalesce(f.infra_ecole_sk, p.infra_ecole_sk), infra_sante_sk = coalesce(f.infra_sante_sk, p.infra_sante_sk),
     infra_college_lycee_sk = coalesce(f.infra_college_lycee_sk, p.infra_college_lycee_sk),
     infra_marche_sk = coalesce(f.infra_marche_sk, p.infra_marche_sk),
     colonnes_imputees = (SELECT array_agg(DISTINCT x) FROM unnest(coalesce(f.colonnes_imputees,'{}') ||
                            CASE WHEN f.dist_route_goudronnee_km IS NULL OR f.dist_college_km IS NULL OR f.dist_lycee_km IS NULL
                                   OR f.dist_centre_sante_km IS NULL OR f.dist_ecole_primaire_km IS NULL OR f.dist_marche_km IS NULL
                                 THEN ARRAY['report_mesure_precedente'] ELSE '{}' END) x),
     est_impute = f.est_impute OR p.est_impute
  FROM dwh.dim_douar dn
  JOIN LATERAL (
    SELECT fp.* FROM dwh.fait_accessibilite_douar fp JOIN dwh.dim_douar dp USING (douar_sk)
    WHERE dp.code_douar = dn.code_douar AND fp.batch_id IS DISTINCT FROM p_batch
    ORDER BY fp.date_mesure_key DESC LIMIT 1) p ON true
  WHERE f.batch_id = p_batch AND dn.douar_sk = f.douar_sk AND p.date_mesure_key <= f.date_mesure_key;

  FOR r IN SELECT DISTINCT dwh.fn_date_key((d->>'date_mesure')::date) k, d->>'source_mesure' s
             FROM staging.lignes(p_batch) d LOOP
    PERFORM dwh.sp_calcul_indices(r.k, r.s);
  END LOOP;
  PERFORM meta.log('fait_accessibilite_douar:externe', p_batch, v_n, t0);
  RETURN v_n;
END $$;

-- =============================================================================
-- 7. Indicateurs communaux (RGPH 2024)
-- =============================================================================
CREATE OR REPLACE FUNCTION dwh.sp_load_indicateurs_commune(p_batch_ind bigint, p_batch_rgph bigint,
                                                          p_millesime smallint DEFAULT 2024)
RETURNS integer LANGUAGE plpgsql AS $$
DECLARE v_n integer; t0 timestamptz := clock_timestamp();
BEGIN
  WITH ind AS (
    SELECT staging.norm_lat(d->>'Commune') AS k, d FROM staging.lignes(p_batch_ind) d
  ), rg AS (
    SELECT staging.norm_lat(d->>'commune') AS k, d FROM staging.lignes(p_batch_rgph) d
  )
  INSERT INTO dwh.fait_indicateurs_commune AS f (commune_sk, millesime, population, menages, taux_handicap_pct,
     taux_analphabetisme_pct, taux_scolarisation_6_11_pct, eau_courante_pct, electricite_pct, ipm_pct,
     taux_pauvrete_pct, taux_vulnerabilite_pct, niveau_etudes, privations_ipm, logement, dist_moy_services, batch_id)
  SELECT c.commune_sk, p_millesime,
         staging.to_int(i.d->>'Population municipale (Effectif)'),
         staging.to_int(i.d->>'Nombre de ménages (Effectif)'),
         staging.to_num(i.d->>'Taux de prévalence du handicap (%)'),
         staging.to_num(i.d->>'Taux d''analphabétisme des 10 ans et plus (%)'),
         staging.to_num(i.d->>'Taux de scolarisation des enfants âgés de 6 à 11 ans, 2023-2024 (%)'),
         staging.to_num(i.d->>'Eau courante (%)'), staging.to_num(i.d->>'Électricité (%)'),
         staging.to_num(i.d->>'Pauvreté multidimensionnelle_IPM (%)'),
         staging.to_num(i.d->>'Pauvreté multidimensionnelle_Taux de pauvreté (%)'),
         staging.to_num(i.d->>'Pauvreté multidimensionnelle_Taux de vulnérabilité (%)'),
         (SELECT jsonb_object_agg(replace(k2, 'Population selon le niveau d''études_', ''), staging.to_num(v2))
            FROM jsonb_each_text(i.d) e(k2, v2) WHERE k2 LIKE 'Population selon le niveau d''études_%'),
         (SELECT jsonb_object_agg(replace(k2, 'Décomposition de l''IPM par source de privation_', ''), staging.to_num(v2))
            FROM jsonb_each_text(i.d) e(k2, v2) WHERE k2 LIKE 'Décomposition de l''IPM%'),
         (SELECT jsonb_object_agg(k2, staging.to_num(v2)) FROM jsonb_each_text(r.d) e(k2, v2)
           WHERE k2 IN ('logements_traditionnels','logements_modernes','logements_sommaires','autres_logements',
                        'villas','appartements','dur_rural','pise_rural','douars_eclates','douars_groupes','douars_disperses')),
         (SELECT jsonb_object_agg(k2, staging.to_num(v2)) FROM jsonb_each_text(r.d) e(k2, v2) WHERE k2 LIKE 'distance_%'),
         p_batch_ind
  FROM ind i
  -- noms latins orthographiés différemment selon les fichiers (ex. 'Bni Hmed Chrquia' /
  -- 'Bni Ahmed Cherqia') : correspondance exacte, sinon meilleure similarité trigram
  JOIN LATERAL (SELECT r0.* FROM rg r0 WHERE r0.k = i.k OR similarity(r0.k, i.k) > 0.30
                ORDER BY (r0.k = i.k) DESC, similarity(r0.k, i.k) DESC LIMIT 1) r ON true
  JOIN dwh.dim_commune c ON staging.norm_ar(c.nom_ar) = staging.norm_ar(r.d->>'commune_arabe')
  ON CONFLICT (commune_sk, millesime) DO UPDATE SET
     population = EXCLUDED.population, menages = EXCLUDED.menages, taux_handicap_pct = EXCLUDED.taux_handicap_pct,
     taux_analphabetisme_pct = EXCLUDED.taux_analphabetisme_pct,
     taux_scolarisation_6_11_pct = EXCLUDED.taux_scolarisation_6_11_pct, eau_courante_pct = EXCLUDED.eau_courante_pct,
     electricite_pct = EXCLUDED.electricite_pct, ipm_pct = EXCLUDED.ipm_pct, taux_pauvrete_pct = EXCLUDED.taux_pauvrete_pct,
     taux_vulnerabilite_pct = EXCLUDED.taux_vulnerabilite_pct, niveau_etudes = EXCLUDED.niveau_etudes,
     privations_ipm = EXCLUDED.privations_ipm, logement = EXCLUDED.logement,
     dist_moy_services = EXCLUDED.dist_moy_services, batch_id = EXCLUDED.batch_id, maj_le = now();
  GET DIAGNOSTICS v_n = ROW_COUNT;
  PERFORM meta.log('fait_indicateurs_commune', p_batch_ind, v_n, t0);
  RETURN v_n;
END $$;

-- =============================================================================
-- 8. Géographie naturelle (SCD1) : sommets, cascades, oueds, plans d'eau, sites
-- =============================================================================
CREATE OR REPLACE FUNCTION dwh.sp_load_geographie(p_batch bigint, p_source text) RETURNS integer
LANGUAGE plpgsql AS $$
-- p_source : montagnes | cascades | oueds | plans_eau | sites_naturels
DECLARE v_n integer; t0 timestamptz := clock_timestamp();
BEGIN
  INSERT INTO dwh.dim_geographie AS g (code_source, categorie, type_detail, nom, altitude_m, surface_ha, longueur_km,
                                       description, attributs, lat, lng, source_donnee, batch_id)
  SELECT CASE WHEN staging.nz(coalesce(d->>'identifiant_osm', '')) IS NOT NULL AND d->>'identifiant_osm' LIKE '%/%'
              THEN d->>'identifiant_osm'
              ELSE p_source || ':' || coalesce(staging.norm_lat(coalesce(d->>'nom', d->>'nom_du_site')), '')
                   || ':' || num END,
         CASE p_source
           WHEN 'montagnes' THEN CASE WHEN d->>'type' ILIKE 'col%' THEN 'col' ELSE 'sommet' END
           WHEN 'cascades'  THEN 'cascade'
           WHEN 'oueds'     THEN 'oued'
           WHEN 'plans_eau' THEN CASE WHEN d->>'type' ILIKE 'source%' THEN 'source' ELSE 'plan_eau' END
           ELSE 'site_naturel' END,
         staging.nz(coalesce(d->>'type', d->>'categorie')),
         staging.nz(coalesce(d->>'nom', d->>'nom_du_site')),
         staging.to_num(d->>'altitude_m'), staging.to_num(d->>'surface_ha'), staging.to_num(d->>'longueur_km'),
         staging.nz(d->>'description'),
         jsonb_strip_nulls(jsonb_build_object(
           'douar_le_plus_proche', staging.nz(d->>'douar_le_plus_proche'),
           'distance_douar_km', staging.to_num(coalesce(d->>'distance_a_ce_douar_km', d->>'distance_km')),
           'hauteur', staging.nz(d->>'hauteur_estimee'), 'affluence', staging.nz(d->>'affluence_touristique'),
           'bassin_versant', staging.nz(d->>'bassin_versant'), 'embouchure', staging.nz(d->>'embouchure_aval'),
           'statut', staging.nz(d->>'statut'), 'superficie', staging.nz(d->>'superficie_dimension'),
           'localisation', staging.nz(coalesce(d->>'localisation', d->>'localisation_commune')))),
         staging.to_num(coalesce(d->>'latitude', d->>'latitude_embouchure')),
         staging.to_num(coalesce(d->>'longitude', d->>'longitude_embouchure')),
         p_source || coalesce(' — ' || staging.nz(d->>'source'), ''), p_batch
  FROM (SELECT data AS d, num_ligne AS num FROM staging.raw_record WHERE batch_id = p_batch) s
  ON CONFLICT (code_source) DO UPDATE SET categorie = EXCLUDED.categorie, type_detail = EXCLUDED.type_detail,
     nom = EXCLUDED.nom, altitude_m = EXCLUDED.altitude_m, surface_ha = EXCLUDED.surface_ha,
     longueur_km = EXCLUDED.longueur_km, description = EXCLUDED.description, attributs = EXCLUDED.attributs,
     lat = EXCLUDED.lat, lng = EXCLUDED.lng, source_donnee = EXCLUDED.source_donnee,
     batch_id = EXCLUDED.batch_id, maj_le = now()
  WHERE (g.nom, g.lat, g.lng, g.attributs, g.description) IS DISTINCT FROM
        (EXCLUDED.nom, EXCLUDED.lat, EXCLUDED.lng, EXCLUDED.attributs, EXCLUDED.description);
  GET DIAGNOSTICS v_n = ROW_COUNT;
  PERFORM meta.log('dim_geographie:' || p_source, p_batch, v_n, t0);
  RETURN v_n;
END $$;

-- Routes OSM (couche carte)
CREATE OR REPLACE FUNCTION dwh.sp_load_routes(p_batch bigint) RETURNS integer
LANGUAGE plpgsql AS $$
DECLARE v_n integer; t0 timestamptz := clock_timestamp();
BEGIN
  INSERT INTO dwh.ref_route_osm AS r (osm_id, highway, nom, surface, est_revetue, longueur_m, geom, batch_id)
  SELECT d->>'osm_id', staging.nz(d->>'highway'), staging.nz(coalesce(nullif(d->>'name:fr',''), d->>'name')),
         staging.nz(d->>'surface'),
         CASE WHEN d->>'surface' IN ('asphalt','concrete','paved','paving_stones','sett') THEN true
              WHEN staging.nz(d->>'surface') IS NOT NULL THEN false END,
         staging.to_num(d->>'length_m'),
         ST_GeomFromText(d->>'geometry_wkt', 4326), p_batch
  FROM staging.lignes(p_batch) d
  WHERE staging.nz(d->>'geometry_wkt') IS NOT NULL
  ON CONFLICT (osm_id) DO UPDATE SET highway = EXCLUDED.highway, nom = EXCLUDED.nom, surface = EXCLUDED.surface,
     est_revetue = EXCLUDED.est_revetue, longueur_m = EXCLUDED.longueur_m, geom = EXCLUDED.geom, batch_id = EXCLUDED.batch_id
  WHERE NOT ST_Equals(r.geom, EXCLUDED.geom) OR (r.highway, r.nom, r.surface) IS DISTINCT FROM (EXCLUDED.highway, EXCLUDED.nom, EXCLUDED.surface);
  GET DIAGNOSTICS v_n = ROW_COUNT;
  PERFORM meta.log('ref_route_osm', p_batch, v_n, t0);
  RETURN v_n;
END $$;

-- =============================================================================
-- 9. Météo : stations, normales mensuelles, pluviométrie, journalier (obs/prévisions)
-- =============================================================================
-- Stations de référence (coordonnées des villes / aéroports)
INSERT INTO dwh.dim_station_meteo (code_station, nom, type_station, dans_province, lat, lng, source_donnee) VALUES
 ('CHEFCHAOUEN_PROV', 'Chefchaouen (province)', 'localisation_climat', true,  35.1688, -5.2636, 'climate-data.org'),
 ('TETOUAN',          'Tétouan',                'station_officielle',  false, 35.5889, -5.3626, 'HCP / DGM'),
 ('TANGER_AEROPORT',  'Tanger-Aéroport',        'station_officielle',  false, 35.7269, -5.9169, 'HCP / DGM'),
 ('LARACHE',          'Larache',                'station_officielle',  false, 35.1932, -6.1557, 'HCP / DGM'),
 ('AL_HOCEIMA',       'Al Hoceima',             'station_officielle',  false, 35.2517, -3.9372, 'HCP / DGM'),
 ('MOYENNE_NATIONALE','Moyenne nationale',      'reference',           false, NULL, NULL,       'HCP / DGM')
ON CONFLICT (code_station) DO NOTHING;

CREATE OR REPLACE FUNCTION dwh.fn_code_station(p_nom text) RETURNS text LANGUAGE sql STABLE AS $$
  SELECT CASE staging.norm_lat(p_nom)
           WHEN 'alhoceima' THEN 'AL_HOCEIMA' WHEN 'larache' THEN 'LARACHE'
           WHEN 'tangeraeroport' THEN 'TANGER_AEROPORT' WHEN 'tetouan' THEN 'TETOUAN'
           WHEN 'moyennenationale' THEN 'MOYENNE_NATIONALE'
           WHEN 'chefchaouenprovince' THEN 'CHEFCHAOUEN_PROV'
           ELSE upper(regexp_replace(unaccent(p_nom), '[^A-Za-z0-9]+', '_', 'g')) END
$$;

CREATE OR REPLACE FUNCTION dwh.sp_load_climat(p_batch bigint) RETURNS integer
LANGUAGE plpgsql AS $$
DECLARE v_n integer; t0 timestamptz := clock_timestamp();
BEGIN
  INSERT INTO dwh.dim_station_meteo (code_station, nom, type_station, dans_province, source_donnee)
  SELECT DISTINCT dwh.fn_code_station(d->>'localisation'), d->>'localisation', 'localisation_climat',
         d->>'localisation' ILIKE '%chefchaouen%', staging.nz(d->>'source')
  FROM staging.lignes(p_batch) d ON CONFLICT (code_station) DO NOTHING;

  INSERT INTO dwh.fait_climat_normale_mensuelle AS f (station_sk, mois, source_donnee, temp_moy_c, temp_min_c,
     temp_max_c, precipitation_mm, humidite_pct, jours_pluie, heures_soleil_jour, batch_id)
  SELECT s.station_sk,
         coalesce(array_position(ARRAY['janvier','fevrier','mars','avril','mai','juin','juillet','aout',
                                       'septembre','octobre','novembre','decembre'], staging.norm_lat(d->>'mois')), 0),
         coalesce(staging.nz(d->>'source'), 'inconnue'),
         staging.to_num(d->>'temperature_moyenne_c'), staging.to_num(d->>'temperature_minimale_c'),
         staging.to_num(d->>'temperature_maximale_c'), staging.to_num(d->>'precipitation_mm'),
         staging.to_num(d->>'humidite_pourcent'), staging.to_num(d->>'jours_de_pluie'),
         staging.to_num(d->>'heures_soleil_jour'), p_batch
  FROM staging.lignes(p_batch) d
  JOIN dwh.dim_station_meteo s ON s.code_station = dwh.fn_code_station(d->>'localisation')
  ON CONFLICT (station_sk, mois, source_donnee) DO UPDATE SET temp_moy_c = EXCLUDED.temp_moy_c,
     temp_min_c = EXCLUDED.temp_min_c, temp_max_c = EXCLUDED.temp_max_c, precipitation_mm = EXCLUDED.precipitation_mm,
     humidite_pct = EXCLUDED.humidite_pct, jours_pluie = EXCLUDED.jours_pluie,
     heures_soleil_jour = EXCLUDED.heures_soleil_jour, batch_id = EXCLUDED.batch_id;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  PERFORM meta.log('fait_climat_normale_mensuelle', p_batch, v_n, t0);
  RETURN v_n;
END $$;

CREATE OR REPLACE FUNCTION dwh.sp_load_pluviometrie(p_batch bigint) RETURNS integer
LANGUAGE plpgsql AS $$
DECLARE v_n integer; t0 timestamptz := clock_timestamp();
BEGIN
  INSERT INTO dwh.dim_station_meteo (code_station, nom, type_station, source_donnee)
  SELECT DISTINCT dwh.fn_code_station(d->>'station'), d->>'station', 'station_officielle', staging.nz(d->>'source')
  FROM staging.lignes(p_batch) d ON CONFLICT (code_station) DO NOTHING;

  INSERT INTO dwh.fait_pluviometrie_annuelle AS f (station_sk, campagne, annee_fin, precipitation_mm, source_donnee, batch_id)
  SELECT s.station_sk, replace(substring(e.k FROM '([0-9]{4}_[0-9]{4})'), '_', '-'),
         substring(e.k FROM '_([0-9]{4})_mm$')::smallint, staging.to_num(e.v), staging.nz(d->>'source'), p_batch
  FROM staging.lignes(p_batch) d
  JOIN dwh.dim_station_meteo s ON s.code_station = dwh.fn_code_station(d->>'station')
  CROSS JOIN LATERAL jsonb_each_text(d) e(k, v)
  WHERE e.k ~ '^pluviometrie_[0-9]{4}_[0-9]{4}_mm$'
  ON CONFLICT (station_sk, campagne) DO UPDATE SET precipitation_mm = EXCLUDED.precipitation_mm,
     source_donnee = EXCLUDED.source_donnee, batch_id = EXCLUDED.batch_id;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  PERFORM meta.log('fait_pluviometrie_annuelle', p_batch, v_n, t0);
  RETURN v_n;
END $$;

-- Météo journalière (observations et prévisions, ex. Open-Meteo / DGM)
-- Lignes attendues : {code_station, nom_station, lat, lng, date, type_donnee, date_emission,
--                     precipitation_mm, neige_cm, temp_min_c, temp_max_c, vent_rafale_kmh, vigilance, source}
CREATE OR REPLACE FUNCTION dwh.sp_load_meteo_journaliere(p_batch bigint) RETURNS integer
LANGUAGE plpgsql AS $$
DECLARE v_n integer; t0 timestamptz := clock_timestamp();
BEGIN
  INSERT INTO dwh.dim_station_meteo AS s (code_station, nom, type_station, dans_province, lat, lng, source_donnee)
  SELECT DISTINCT ON (d->>'code_station') d->>'code_station', coalesce(d->>'nom_station', d->>'code_station'),
         'point_grille', true, staging.to_num(d->>'lat'), staging.to_num(d->>'lng'), d->>'source'
  FROM staging.lignes(p_batch) d
  ON CONFLICT (code_station) DO NOTHING;

  INSERT INTO dwh.fait_meteo_journaliere AS f (station_sk, date_key, type_donnee, date_emission_key, precipitation_mm,
     neige_cm, temp_min_c, temp_max_c, vent_rafale_kmh, vigilance, source_donnee, batch_id)
  SELECT s.station_sk, dwh.fn_date_key((d->>'date')::date), d->>'type_donnee',
         dwh.fn_date_key(coalesce((d->>'date_emission')::date, (d->>'date')::date)),
         staging.to_num(d->>'precipitation_mm'), staging.to_num(d->>'neige_cm'),
         staging.to_num(d->>'temp_min_c'), staging.to_num(d->>'temp_max_c'),
         staging.to_num(d->>'vent_rafale_kmh'), staging.to_int(d->>'vigilance'), coalesce(d->>'source','inconnue'), p_batch
  FROM staging.lignes(p_batch) d
  JOIN dwh.dim_station_meteo s ON s.code_station = d->>'code_station'
  ON CONFLICT (station_sk, date_key, type_donnee, date_emission_key) DO UPDATE SET
     precipitation_mm = EXCLUDED.precipitation_mm, neige_cm = EXCLUDED.neige_cm, temp_min_c = EXCLUDED.temp_min_c,
     temp_max_c = EXCLUDED.temp_max_c, vent_rafale_kmh = EXCLUDED.vent_rafale_kmh, vigilance = EXCLUDED.vigilance,
     source_donnee = EXCLUDED.source_donnee, batch_id = EXCLUDED.batch_id, maj_le = now();
  GET DIAGNOSTICS v_n = ROW_COUNT;
  PERFORM dwh.sp_calcul_ponts();
  PERFORM meta.log('fait_meteo_journaliere', p_batch, v_n, t0);
  RETURN v_n;
END $$;

-- =============================================================================
-- 10. Ponts spatiaux douar -> stations météo (3 plus proches) et douar -> barrages
-- =============================================================================
CREATE OR REPLACE FUNCTION dwh.sp_calcul_ponts() RETURNS integer
LANGUAGE plpgsql AS $$
DECLARE v_n integer;
BEGIN
  DELETE FROM dwh.pont_douar_station;
  INSERT INTO dwh.pont_douar_station (code_douar, station_sk, rang, distance_km)
  SELECT d.code_douar, s.station_sk, s.rang, s.km
  FROM dwh.dim_douar d
  CROSS JOIN LATERAL (
    SELECT st.station_sk, (row_number() OVER (ORDER BY st.geom <-> d.geom))::smallint AS rang,
           round((ST_Distance(st.geom, d.geom)/1000)::numeric, 2) AS km
    FROM dwh.dim_station_meteo st WHERE st.geom IS NOT NULL
    ORDER BY st.geom <-> d.geom LIMIT 3) s
  WHERE d.est_courant AND d.geom IS NOT NULL;
  GET DIAGNOSTICS v_n = ROW_COUNT;

  DELETE FROM dwh.pont_douar_barrage;
  INSERT INTO dwh.pont_douar_barrage (code_douar, infra_sk, distance_km)
  SELECT d.code_douar, b.infra_sk, round((ST_Distance(b.geom, d.geom)/1000)::numeric, 2)
  FROM dwh.dim_douar d
  JOIN dwh.dim_infrastructure b ON b.est_courant AND b.categorie = 'barrage' AND b.geom IS NOT NULL
   AND ST_DWithin(b.geom, d.geom, 50000)
  WHERE d.est_courant AND d.geom IS NOT NULL;
  RETURN v_n;
END $$;
