-- =============================================================================
-- RURALINK — 11 : Découpage territorial (frontières) et localisation
--
-- 1) HIÉRARCHIE OFFICIELLE déduite de l'indexation HCP du code douar (13 chiffres) :
--
--      1 5 1 | 0 3 | 0 3 | 2 0 1 | 0 0 1
--      ───── ─────  ───── ─────── ───────
--      prov.  cercle commune fraction douar
--
--      niveau     code (clé)          exemple            nombre
--      province   151                 151                1
--      cercle     151.CC              151.03             6 codes HCP
--      commune    CC.MM               03.03              27
--      fraction   CC.MM.FFF           03.03.201          147
--      douar      13 chiffres         1510303201001      792
--
-- 2) FRONTIÈRES CONCRÈTES (polygones) :
--      * si des limites officielles sont chargées dans dwh.limite_officielle
--        (HCP / Direction Générale des Collectivités Territoriales / OSM admin_level),
--        elles sont utilisées telles quelles ;
--      * sinon, APPROXIMATION reproductible : diagramme de Voronoï des douars
--        géolocalisés (chaque douar reçoit sa « zone d'influence »), découpé par
--        l'enveloppe de la province, puis fusionné niveau par niveau
--        (douar -> fraction -> commune -> cercle). Chaque polygone porte sa méthode.
--
-- 3) LOCALISATION : api.fn_localiser_point(lat, lng) répond à « où suis-je ? »
--    (province, cercle, commune, fraction, douar, douars et services proches).
--    C'est la brique utilisée par le chatbot : la position GPS ne quitte jamais
--    le serveur, Gemini ne reçoit que le résultat (noms, distances).
-- =============================================================================

-- -----------------------------------------------------------------------------
-- Limites officielles (optionnelles) — à charger dès qu'elles sont disponibles
-- ex. : INSERT ... SELECT 'commune', '03.03', ST_Multi(ST_GeomFromGeoJSON(...)), 'DGCT 2024'
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS dwh.limite_officielle (
    niveau  text NOT NULL CHECK (niveau IN ('province','cercle','commune','fraction')),
    code    text NOT NULL,
    geom    geometry(MultiPolygon, 4326) NOT NULL,
    source  text NOT NULL,
    charge_le timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (niveau, code)
);

-- -----------------------------------------------------------------------------
-- dim_territoire : une ligne par unité territoriale, tous niveaux confondus
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS dwh.dim_territoire (
    territoire_sk  serial PRIMARY KEY,
    niveau         text NOT NULL CHECK (niveau IN ('province','cercle','commune','fraction','douar')),
    niveau_rang    smallint NOT NULL,              -- 1 province ... 5 douar
    code           text NOT NULL,
    code_parent    text,
    niveau_parent  text,
    nom_ar         text,
    nom_fr         text,
    nb_douars      integer,
    nb_douars_localises integer,
    population     integer,
    menages        integer,
    centre_lat     numeric(9,6),
    centre_lng     numeric(9,6),
    geom           geometry(MultiPolygon, 4326),   -- frontière (officielle ou approximée)
    surface_km2    numeric(10,2),
    methode_limite text NOT NULL CHECK (methode_limite IN ('officielle','voronoi_douars','enveloppe_douars','aucune')),
    maj_le         timestamptz NOT NULL DEFAULT now(),
    UNIQUE (niveau, code)
);
CREATE INDEX IF NOT EXISTS ix_territoire_geom   ON dwh.dim_territoire USING gist (geom);
CREATE INDEX IF NOT EXISTS ix_territoire_parent ON dwh.dim_territoire (niveau_parent, code_parent);

-- Hiérarchie complète de chaque douar (lecture simple pour l'app et le chatbot)
CREATE OR REPLACE VIEW dwh.v_hierarchie_douar AS
SELECT d.code_douar,
       '151'                                                  AS code_province,
       '151.' || substr(d.code_douar,4,2)                     AS code_cercle,
       substr(d.code_douar,4,2) || '.' || substr(d.code_douar,6,2) AS code_commune,
       substr(d.code_douar,4,2) || '.' || substr(d.code_douar,6,2) || '.' || substr(d.code_douar,8,3) AS code_fraction,
       substr(d.code_douar,11,3)                              AS numero_douar,
       d.nom_ar, d.nom_fr, d.cercle_ar, c.nom_ar AS commune_ar, c.nom_fr AS commune_fr, d.fraction_ar,
       d.lat, d.lng, d.geocodage_methode
FROM dwh.dim_douar d JOIN dwh.dim_commune c USING (commune_sk)
WHERE d.est_courant;

-- -----------------------------------------------------------------------------
-- Construction du découpage (relancée après chaque chargement de douars)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION dwh.sp_construire_territoire() RETURNS jsonb
LANGUAGE plpgsql AS $$
DECLARE
  v_env geometry;     -- enveloppe de la province
  t0 timestamptz := clock_timestamp();
  r jsonb;
BEGIN
  -- Points : douars courants avec population
  DROP TABLE IF EXISTS tmp_pts;
  CREATE TEMP TABLE tmp_pts AS
  SELECT h.*, ST_SetSRID(ST_MakePoint(h.lng, h.lat), 4326) AS g,
         (h.geocodage_methode NOT IN ('centroide_commune','non_localise')) AS localise,
         p.population, p.menages
  FROM dwh.v_hierarchie_douar h
  LEFT JOIN LATERAL (SELECT fp.population, fp.menages FROM dwh.fait_population_douar fp
                     JOIN dwh.dim_douar dd USING (douar_sk)
                     WHERE dd.code_douar = h.code_douar ORDER BY fp.millesime DESC LIMIT 1) p ON true;

  -- Enveloppe de la province : officielle, sinon enveloppe concave des douars + 3 km
  SELECT geom INTO v_env FROM dwh.limite_officielle WHERE niveau = 'province' AND code = '151';
  IF v_env IS NULL THEN
    SELECT ST_Buffer(ST_ConcaveHull(ST_Collect(g), 0.3)::geography, 3000)::geometry
      INTO v_env FROM tmp_pts WHERE localise;
  END IF;

  -- Zones d'influence (Voronoï) des douars géolocalisés, découpées par la province
  DROP TABLE IF EXISTS tmp_cellules;
  CREATE TEMP TABLE tmp_cellules AS
  WITH v AS (
    SELECT (ST_Dump(ST_VoronoiPolygons(ST_Collect(g), 0, ST_Expand(v_env, 0.1)))).geom AS cell
    FROM tmp_pts WHERE localise
  )
  SELECT p.code_douar, p.code_fraction, p.code_commune, p.code_cercle,
         ST_Multi(ST_CollectionExtract(ST_Intersection(v.cell, v_env), 3)) AS geom
  FROM v JOIN tmp_pts p ON p.localise AND ST_Intersects(v.cell, p.g);
  -- (deux douars au même point partagent une cellule : on garde la 1re)
  DELETE FROM tmp_cellules a USING tmp_cellules b
   WHERE a.code_douar > b.code_douar AND ST_Equals(a.geom, b.geom);

  DELETE FROM dwh.dim_territoire;

  -- PROVINCE
  INSERT INTO dwh.dim_territoire (niveau, niveau_rang, code, nom_ar, nom_fr, nb_douars, nb_douars_localises,
         population, menages, centre_lat, centre_lng, geom, methode_limite)
  SELECT 'province', 1, '151', 'إقليم شفشاون', 'Province de Chefchaouen', count(*), count(*) FILTER (WHERE localise),
         sum(population), sum(menages), 35.1688, -5.2636, ST_Multi(v_env),
         CASE WHEN EXISTS (SELECT 1 FROM dwh.limite_officielle WHERE niveau='province') THEN 'officielle'
              ELSE 'enveloppe_douars' END
  FROM tmp_pts;

  -- CERCLE / COMMUNE / FRACTION : fusion des cellules (ou limite officielle si présente)
  INSERT INTO dwh.dim_territoire (niveau, niveau_rang, code, code_parent, niveau_parent, nom_ar, nom_fr,
         nb_douars, nb_douars_localises, population, menages, centre_lat, centre_lng, geom, methode_limite)
  SELECT x.niveau, x.rang, x.code, x.code_parent, x.niveau_parent, x.nom_ar, x.nom_fr,
         x.nb, x.nb_loc, x.pop, x.men,
         round(ST_Y(ST_Centroid(coalesce(o.geom, x.geom, x.pts)))::numeric, 6),
         round(ST_X(ST_Centroid(coalesce(o.geom, x.geom, x.pts)))::numeric, 6),
         coalesce(o.geom, x.geom),
         CASE WHEN o.geom IS NOT NULL THEN 'officielle' WHEN x.geom IS NOT NULL THEN 'voronoi_douars' ELSE 'aucune' END
  FROM (
    SELECT 'cercle' niveau, 2 rang, p.code_cercle code, '151' code_parent, 'province' niveau_parent,
           mode() WITHIN GROUP (ORDER BY p.cercle_ar) nom_ar, NULL::text nom_fr,
           count(*) nb, count(*) FILTER (WHERE p.localise) nb_loc, sum(p.population) pop, sum(p.menages) men,
           (SELECT ST_Multi(ST_Union(c.geom)) FROM tmp_cellules c WHERE c.code_cercle = p.code_cercle) geom,
           ST_Collect(p.g) pts
    FROM tmp_pts p GROUP BY p.code_cercle
    UNION ALL
    SELECT 'commune', 3, p.code_commune, p.code_cercle, 'cercle',
           max(p.commune_ar), max(p.commune_fr), count(*), count(*) FILTER (WHERE p.localise),
           sum(p.population), sum(p.menages),
           (SELECT ST_Multi(ST_Union(c.geom)) FROM tmp_cellules c WHERE c.code_commune = p.code_commune),
           ST_Collect(p.g)
    FROM tmp_pts p GROUP BY p.code_commune, p.code_cercle
    UNION ALL
    SELECT 'fraction', 4, p.code_fraction, p.code_commune, 'commune',
           mode() WITHIN GROUP (ORDER BY p.fraction_ar), NULL, count(*), count(*) FILTER (WHERE p.localise),
           sum(p.population), sum(p.menages),
           (SELECT ST_Multi(ST_Union(c.geom)) FROM tmp_cellules c WHERE c.code_fraction = p.code_fraction),
           ST_Collect(p.g)
    FROM tmp_pts p GROUP BY p.code_fraction, p.code_commune
  ) x
  LEFT JOIN dwh.limite_officielle o ON o.niveau = x.niveau AND o.code = x.code;

  -- DOUAR : zone d'influence (si géolocalisé)
  INSERT INTO dwh.dim_territoire (niveau, niveau_rang, code, code_parent, niveau_parent, nom_ar, nom_fr,
         nb_douars, nb_douars_localises, population, menages, centre_lat, centre_lng, geom, methode_limite)
  SELECT 'douar', 5, p.code_douar, p.code_fraction, 'fraction', p.nom_ar, p.nom_fr, 1, p.localise::int,
         p.population, p.menages, p.lat, p.lng, c.geom,
         CASE WHEN c.geom IS NOT NULL THEN 'voronoi_douars' ELSE 'aucune' END
  FROM tmp_pts p LEFT JOIN tmp_cellules c USING (code_douar);

  UPDATE dwh.dim_territoire SET surface_km2 = round((ST_Area(geom::geography) / 1e6)::numeric, 2)
   WHERE geom IS NOT NULL;

  SELECT jsonb_object_agg(niveau, n) INTO r FROM (SELECT niveau, count(*) n FROM dwh.dim_territoire GROUP BY 1) s;
  PERFORM meta.log('dim_territoire', NULL, (SELECT count(*)::int FROM dwh.dim_territoire), t0, r::text);
  RETURN r;
END $$;

-- -----------------------------------------------------------------------------
-- LOCALISATION D'UN POINT GPS
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION api.fn_localiser_point(p_lat numeric, p_lng numeric)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  g  geometry  := ST_SetSRID(ST_MakePoint(p_lng, p_lat), 4326);
  gg geography := ST_SetSRID(ST_MakePoint(p_lng, p_lat), 4326)::geography;
  v_prov dwh.dim_territoire; v_com dwh.dim_territoire; v_frac dwh.dim_territoire; v_cer dwh.dim_territoire;
  v_zone text; v_dans boolean; v_dist_bord numeric; v_ref geography; v_urbain boolean;
  res jsonb;
BEGIN
  IF p_lat IS NULL OR p_lng IS NULL OR p_lat NOT BETWEEN -90 AND 90 OR p_lng NOT BETWEEN -180 AND 180 THEN
    RETURN jsonb_build_object('erreur', 'coordonnées invalides');
  END IF;

  SELECT * INTO v_prov FROM dwh.dim_territoire WHERE niveau = 'province';
  v_dans := ST_Covers(v_prov.geom, g);
  IF NOT v_dans THEN
    v_dist_bord := round((ST_Distance(v_prov.geom::geography, gg) / 1000)::numeric, 1);
  END IF;

  -- commune / fraction : polygone qui contient le point, sinon le plus proche
  SELECT * INTO v_com FROM dwh.dim_territoire
   WHERE niveau = 'commune' AND geom IS NOT NULL
   ORDER BY ST_Covers(geom, g) DESC, geom <-> g LIMIT 1;
  SELECT * INTO v_frac FROM dwh.dim_territoire
   WHERE niveau = 'fraction' AND geom IS NOT NULL AND code_parent = v_com.code
   ORDER BY ST_Covers(geom, g) DESC, geom <-> g LIMIT 1;
  SELECT * INTO v_cer FROM dwh.dim_territoire WHERE niveau = 'cercle' AND code = v_com.code_parent;
  SELECT code INTO v_zone FROM dwh.dim_territoire WHERE niveau = 'douar' AND ST_Covers(geom, g) LIMIT 1;

  v_ref := ST_SetSRID(ST_MakePoint(meta.param_num('chefchaouen_lng'), meta.param_num('chefchaouen_lat')),4326)::geography;
  -- La ville de Chefchaouen est une commune URBAINE, absente des données douars (rurales) :
  -- on la détecte par un rayon paramétrable autour du centre-ville.
  v_urbain := ST_DWithin(gg, v_ref, coalesce(meta.param_num('chefchaouen_rayon_urbain_km'), 2.5) * 1000);

  res := jsonb_build_object(
    'dans_province', v_dans,
    'distance_hors_province_km', v_dist_bord,
    'precision_limites', CASE WHEN v_com.methode_limite = 'officielle' THEN 'limites officielles'
                              ELSE 'limites approximées (zones d''influence des douars)' END,
    'province', jsonb_build_object('code', '151', 'nom', 'Province de Chefchaouen'),
    'zone_urbaine', CASE WHEN v_urbain THEN 'Ville de Chefchaouen (commune urbaine, hors découpage des douars ruraux)' END,
    'cercle',   jsonb_build_object('code', v_cer.code, 'nom_ar', v_cer.nom_ar),
    'commune',  jsonb_build_object('code', v_com.code, 'nom_fr', v_com.nom_fr, 'nom_ar', v_com.nom_ar,
                                   'contient_le_point', ST_Covers(v_com.geom, g) AND NOT v_urbain,
                                   'remarque', CASE WHEN v_urbain THEN 'commune rurale la plus proche'
                                                    WHEN NOT ST_Covers(v_com.geom, g) THEN 'commune la plus proche' END),
    'fraction', jsonb_build_object('code', v_frac.code, 'nom_ar', v_frac.nom_ar),
    'distance_chefchaouen_km', round((ST_Distance(gg, v_ref) / 1000)::numeric, 1),
    'dans_perimetre_cible', ST_DWithin(gg, v_ref, meta.param_num('perimetre_cible_km') * 1000),
    'douar_de_la_zone', (SELECT jsonb_build_object('code_douar', p.code_douar, 'nom_ar', p.nom_ar, 'nom_fr', p.nom_fr)
                           FROM mart.mv_douar_profil p WHERE p.code_douar = v_zone),
    'douars_proches', (SELECT coalesce(jsonb_agg(x ORDER BY (x->>'distance_km')::numeric), '[]') FROM (
        SELECT jsonb_build_object('code_douar', p.code_douar, 'nom_ar', p.nom_ar, 'nom_fr', p.nom_fr,
                 'commune', p.commune_fr, 'distance_km', round((ST_Distance(p.geom, gg)/1000)::numeric, 2),
                 'niveau_risque', p.niveau_risque, 'indice_isolement', p.indice_isolement,
                 'position', CASE WHEN p.geocodage_methode = 'centroide_commune' THEN 'approximative' ELSE 'GPS' END) x
        FROM mart.mv_douar_profil p
        WHERE p.geom IS NOT NULL AND p.geocodage_methode <> 'centroide_commune'
        ORDER BY p.geom <-> gg LIMIT 5) s),
    'services_proches', (SELECT jsonb_object_agg(famille, s) FROM (
        SELECT DISTINCT ON (i.famille) i.famille,
               jsonb_build_object('nom', coalesce(i.nom, i.type_source), 'categorie', i.categorie,
                                  'distance_km', round((ST_Distance(i.geom, gg)/1000)::numeric, 1)) s
        FROM dwh.dim_infrastructure i
        WHERE i.est_courant AND i.geom IS NOT NULL AND NOT i.doublon_possible
          AND i.categorie IN ('ecole_primaire','ecole','college','lycee','centre_sante','hopital','marche_urbain','souk')
        ORDER BY i.famille, i.geom <-> gg) t)
  );
  RETURN jsonb_strip_nulls(res);
END $$;

-- -----------------------------------------------------------------------------
-- Outils chatbot liés à la localisation et au découpage
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION api.chat_ma_localisation(p_lat numeric, p_lng numeric)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp SET statement_timeout = '3s' AS $$
  SELECT api.fn_localiser_point(p_lat, p_lng)
$$;

-- Douars autour d'une position (rayon borné), filtrables par niveau de risque
CREATE OR REPLACE FUNCTION api.chat_douars_autour(p_lat numeric, p_lng numeric, p_rayon_km numeric DEFAULT 10,
                                                  p_niveau_min text DEFAULT NULL, p_limite int DEFAULT 10)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp SET statement_timeout = '3s' AS $$
  WITH pt AS (SELECT ST_SetSRID(ST_MakePoint(p_lng, p_lat),4326)::geography g,
                     least(greatest(coalesce(p_rayon_km,10),0.5),50) * 1000 r)
  SELECT coalesce(jsonb_agg(x ORDER BY (x->>'distance_km')::numeric), '[]') FROM (
    SELECT jsonb_build_object('code_douar', s.code_douar, 'nom_ar', s.nom_ar, 'nom_fr', s.nom_fr,
             'commune', s.commune_fr, 'distance_km', round((ST_Distance(s.geom, pt.g)/1000)::numeric, 1),
             'population', s.population, 'niveau_risque', s.niveau_risque, 'indice_isolement', s.indice_isolement,
             'score_priorite', s.score_priorite, 'demandes_ouvertes', s.nb_demandes_ouvertes,
             'position', CASE WHEN s.geocodage_methode = 'centroide_commune' THEN 'approximative' ELSE 'GPS' END) x
    FROM mart.v_douar_situation s
    CROSS JOIN pt
    LEFT JOIN ref.niveau_risque nr ON nr.code = s.niveau_risque
    WHERE ST_DWithin(s.geom, pt.g, pt.r)
      AND (p_niveau_min IS NULL OR nr.niveau_id >= (SELECT niveau_id FROM ref.niveau_risque WHERE code = p_niveau_min))
    ORDER BY s.geom <-> pt.g
    LIMIT least(greatest(coalesce(p_limite,10),1),25)) t
$$;

-- Besoins ouverts autour d'une position (pour un aidant sur le terrain)
CREATE OR REPLACE FUNCTION api.chat_besoins_autour(p_lat numeric, p_lng numeric, p_rayon_km numeric DEFAULT 20,
                                                   p_limite int DEFAULT 10)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp SET statement_timeout = '3s' AS $$
  WITH pt AS (SELECT ST_SetSRID(ST_MakePoint(p_lng, p_lat),4326)::geography g,
                     least(greatest(coalesce(p_rayon_km,20),1),100) * 1000 r)
  SELECT coalesce(jsonb_agg(x ORDER BY (x->>'urgence')::int DESC, (x->>'distance_km')::numeric), '[]') FROM (
    SELECT jsonb_build_object('code_douar', b.code_douar, 'douar', b.nom_ar, 'commune', b.commune_fr,
             'type', b.type_intervention_code, 'urgence', b.urgence, 'nb_personnes', b.nb_personnes,
             'attente_h', b.attente_h,
             'distance_km', round((ST_Distance(ST_SetSRID(ST_MakePoint(b.lng,b.lat),4326)::geography, pt.g)/1000)::numeric, 1)) x
    FROM mart.v_besoins_non_couverts b CROSS JOIN pt
    WHERE b.lat IS NOT NULL AND ST_DWithin(ST_SetSRID(ST_MakePoint(b.lng,b.lat),4326)::geography, pt.g, pt.r)
    LIMIT least(greatest(coalesce(p_limite,10),1),25)) t
$$;

-- Découpage : une unité (code ou nom), sa chaîne de parents et ses subdivisions
CREATE OR REPLACE FUNCTION api.chat_decoupage(p_texte text, p_niveau text DEFAULT NULL)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp SET statement_timeout = '3s' AS $$
  WITH u AS (
    SELECT t.* FROM dwh.dim_territoire t
    WHERE (p_niveau IS NULL OR t.niveau = p_niveau)
      AND (t.code = p_texte OR staging.norm_ar(t.nom_ar) = staging.norm_ar(p_texte)
           OR staging.norm_lat(t.nom_fr) = staging.norm_lat(p_texte)
           OR similarity(coalesce(staging.norm_lat(t.nom_fr),''), coalesce(staging.norm_lat(p_texte),'')) > 0.5
           OR similarity(coalesce(staging.norm_ar(t.nom_ar),''), coalesce(staging.norm_ar(p_texte),'')) > 0.6)
    ORDER BY (t.code = p_texte) DESC, t.niveau_rang,
             greatest(similarity(coalesce(staging.norm_lat(t.nom_fr),''), coalesce(staging.norm_lat(p_texte),'')),
                      similarity(coalesce(staging.norm_ar(t.nom_ar),''), coalesce(staging.norm_ar(p_texte),''))) DESC
    LIMIT 1
  )
  SELECT jsonb_strip_nulls(jsonb_build_object(
    'niveau', u.niveau, 'code', u.code, 'nom_ar', u.nom_ar, 'nom_fr', u.nom_fr,
    'population', u.population, 'menages', u.menages, 'nb_douars', u.nb_douars,
    'nb_douars_localises_gps', u.nb_douars_localises, 'surface_km2_approx', u.surface_km2,
    'methode_limite', u.methode_limite,
    'parents', (WITH RECURSIVE ch AS (
                  SELECT p.niveau, p.code, p.nom_ar, p.nom_fr, p.code_parent, p.niveau_parent, p.niveau_rang
                  FROM dwh.dim_territoire p WHERE p.niveau = u.niveau_parent AND p.code = u.code_parent
                  UNION ALL
                  SELECT p.niveau, p.code, p.nom_ar, p.nom_fr, p.code_parent, p.niveau_parent, p.niveau_rang
                  FROM dwh.dim_territoire p JOIN ch ON p.niveau = ch.niveau_parent AND p.code = ch.code_parent)
                SELECT jsonb_agg(jsonb_strip_nulls(jsonb_build_object('niveau', niveau, 'code', code,
                         'nom_ar', nom_ar, 'nom_fr', nom_fr)) ORDER BY niveau_rang) FROM ch),
    'subdivisions', (SELECT jsonb_agg(jsonb_strip_nulls(jsonb_build_object('niveau', e.niveau, 'code', e.code,
                         'nom_ar', e.nom_ar, 'nom_fr', e.nom_fr, 'population', e.population,
                         'nb_douars', e.nb_douars)) ORDER BY e.code)
                     FROM (SELECT * FROM dwh.dim_territoire e WHERE e.niveau_parent = u.niveau AND e.code_parent = u.code
                           ORDER BY e.code LIMIT 60) e)))
  FROM u
$$;

-- GeoJSON des limites (pour l'affichage ou l'export SIG)
CREATE OR REPLACE FUNCTION api.territoire_geojson(p_niveau text DEFAULT 'commune', p_tolerance numeric DEFAULT 0.0005)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT jsonb_build_object('type','FeatureCollection','features', coalesce(jsonb_agg(jsonb_build_object(
    'type','Feature','id', t.code,
    'geometry', ST_AsGeoJSON(ST_SimplifyPreserveTopology(t.geom, p_tolerance), 6)::jsonb,
    'properties', jsonb_strip_nulls(jsonb_build_object('niveau', t.niveau, 'code', t.code, 'code_parent', t.code_parent,
       'nom_ar', t.nom_ar, 'nom_fr', t.nom_fr, 'population', t.population, 'nb_douars', t.nb_douars,
       'surface_km2', t.surface_km2, 'methode_limite', t.methode_limite)))), '[]'))
  FROM dwh.dim_territoire t WHERE t.niveau = p_niveau AND t.geom IS NOT NULL
$$;

-- Aidants autour d'un douar (le chatbot ne manipule pas de coordonnées)
CREATE OR REPLACE FUNCTION api.chat_aidants_autour_douar(p_code_douar text, p_rayon_km numeric DEFAULT 30,
                                                         p_type_intervention text DEFAULT NULL)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp SET statement_timeout = '3s' AS $$
  SELECT api.chat_aidants_proches(d.lat, d.lng, p_rayon_km, p_type_intervention)
  FROM dwh.dim_douar d WHERE d.est_courant AND d.code_douar = p_code_douar AND d.lat IS NOT NULL
$$;

INSERT INTO meta.parametre (cle, valeur, description) VALUES
 ('chefchaouen_rayon_urbain_km', '2.5', 'Rayon (km) considéré comme la ville de Chefchaouen (commune urbaine)')
ON CONFLICT (cle) DO NOTHING;

-- Droits
GRANT EXECUTE ON FUNCTION api.chat_aidants_autour_douar(text, numeric, text) TO rl_chatbot, rl_backend;
REVOKE ALL ON FUNCTION api.fn_localiser_point(numeric, numeric), api.chat_ma_localisation(numeric, numeric),
  api.chat_douars_autour(numeric, numeric, numeric, text, int), api.chat_besoins_autour(numeric, numeric, numeric, int),
  api.chat_decoupage(text, text), api.territoire_geojson(text, numeric) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION api.chat_ma_localisation(numeric, numeric),
  api.chat_douars_autour(numeric, numeric, numeric, text, int), api.chat_besoins_autour(numeric, numeric, numeric, int),
  api.chat_decoupage(text, text) TO rl_chatbot, rl_backend;
GRANT EXECUTE ON FUNCTION api.fn_localiser_point(numeric, numeric), api.territoire_geojson(text, numeric) TO rl_backend;
GRANT SELECT ON dwh.dim_territoire, dwh.limite_officielle, dwh.v_hierarchie_douar TO rl_bi;
GRANT EXECUTE ON FUNCTION dwh.sp_construire_territoire() TO rl_etl;
