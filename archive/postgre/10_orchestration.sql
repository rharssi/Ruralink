-- =============================================================================
-- RURALINK — 10 : Orchestration (intégration des batches + refresh des marts)
-- =============================================================================

-- -----------------------------------------------------------------------------
-- Intègre tous les batches « stagés » dans le bon ordre de dépendance.
-- Idempotent : sans nouveau batch, ne fait rien. Une source absente => sautée.
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION dwh.sp_integrer_tout(p_date date DEFAULT current_date)
RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE
  r jsonb := '{}';
  b_pop bigint := meta.fn_batch_a_integrer('population_douars');
  b_rg  bigint := meta.fn_batch_a_integrer('rgph_communes');
  b_ind bigint := meta.fn_batch_a_integrer('indicateurs_communes');
  b_vil bigint := meta.fn_batch_a_integrer('villages_osm');
  b_eco bigint := meta.fn_batch_a_integrer('ecoles_osm');
  b_san bigint := meta.fn_batch_a_integrer('sante_osm');
  b_mar bigint := meta.fn_batch_a_integrer('marches_osm');
  b_bp  bigint := meta.fn_batch_a_integrer('barrages_projets');
  b_be  bigint := meta.fn_batch_a_integrer('barrages_etat');
  b_rou bigint := meta.fn_batch_a_integrer('routes_osm');
  b_cli bigint := meta.fn_batch_a_integrer('climat_mensuel');
  b_plu bigint := meta.fn_batch_a_integrer('pluviometrie_stations');
  b_mj  bigint := meta.fn_batch_a_integrer('meteo_journaliere');
  b_acx bigint := meta.fn_batch_a_integrer('accessibilite_externe');
  b_geo bigint; s text; geo_srcs text[] := ARRAY['montagnes','cascades','oueds','plans_eau','sites_naturels'];
  v_infra_change boolean := false;
  v_territoire boolean := false;
BEGIN
  IF NOT pg_try_advisory_xact_lock(hashtext('dwh.sp_integrer_tout')) THEN
    RETURN jsonb_build_object('statut','deja_en_cours');
  END IF;

  -- Pour les jointures, on utilise le dernier batch connu même s'il est déjà intégré
  b_rg := coalesce(b_rg, (SELECT max(batch_id) FROM meta.batch WHERE source_code='rgph_communes' AND statut='integre'));

  -- 1. Référentiels géographiques et infrastructures
  IF b_vil IS NOT NULL THEN r := r || jsonb_build_object('villages', dwh.sp_load_villages(b_vil)); END IF;
  IF b_eco IS NOT NULL THEN r := r || jsonb_build_object('ecoles', dwh.sp_load_infra_osm(b_eco, 'ecoles_osm', p_date)); v_infra_change := true; END IF;
  IF b_san IS NOT NULL THEN r := r || jsonb_build_object('sante',  dwh.sp_load_infra_osm(b_san, 'sante_osm', p_date));  v_infra_change := true; END IF;
  IF b_mar IS NOT NULL THEN r := r || jsonb_build_object('marches',dwh.sp_load_infra_osm(b_mar, 'marches_osm', p_date)); v_infra_change := true; END IF;
  IF b_bp IS NOT NULL OR b_be IS NOT NULL THEN
    b_bp := coalesce(b_bp, (SELECT max(batch_id) FROM meta.batch WHERE source_code='barrages_projets' AND statut='integre'));
    b_be := coalesce(b_be, (SELECT max(batch_id) FROM meta.batch WHERE source_code='barrages_etat' AND statut='integre'));
    r := r || jsonb_build_object('barrages', dwh.sp_load_barrages(b_bp, b_be, p_date));
  END IF;
  FOREACH s IN ARRAY geo_srcs LOOP
    b_geo := meta.fn_batch_a_integrer(s);
    IF b_geo IS NOT NULL THEN
      r := r || jsonb_build_object(s, dwh.sp_load_geographie(b_geo, s));
      PERFORM meta.fn_batch_terminer(b_geo, 'integre');
    END IF;
  END LOOP;
  IF b_rou IS NOT NULL THEN r := r || jsonb_build_object('routes', dwh.sp_load_routes(b_rou)); END IF;

  -- 2. Communes, géocodage, douars (SCD2), faits population / accessibilité
  --    (si seules les infrastructures ont changé, on recalcule l'accessibilité
  --     à partir du dernier batch population déjà intégré)
  IF b_pop IS NULL AND (v_infra_change OR b_vil IS NOT NULL) THEN
    b_pop := (SELECT max(batch_id) FROM meta.batch WHERE source_code='population_douars' AND statut='integre');
  END IF;
  IF b_pop IS NOT NULL AND b_rg IS NOT NULL THEN
    r := r || jsonb_build_object('communes',      dwh.sp_load_communes(b_pop, b_rg));
    r := r || jsonb_build_object('geocodage',     dwh.sp_geocoder_douars(b_pop));
    r := r || jsonb_build_object('dim_douar',     dwh.sp_load_dim_douar(b_pop, p_date));
    r := r || jsonb_build_object('population',    dwh.sp_load_fait_population(b_pop));
    r := r || jsonb_build_object('accessibilite', dwh.sp_load_fait_accessibilite_hcp(b_pop));
    v_territoire := true;
  END IF;
  IF b_ind IS NOT NULL AND b_rg IS NOT NULL THEN
    r := r || jsonb_build_object('indicateurs_commune', dwh.sp_load_indicateurs_commune(b_ind, b_rg));
  END IF;
  IF b_acx IS NOT NULL THEN r := r || jsonb_build_object('accessibilite_externe', dwh.sp_load_fait_accessibilite_externe(b_acx)); END IF;

  -- 3. Météo
  IF b_cli IS NOT NULL THEN r := r || jsonb_build_object('climat', dwh.sp_load_climat(b_cli)); END IF;
  IF b_plu IS NOT NULL THEN r := r || jsonb_build_object('pluviometrie', dwh.sp_load_pluviometrie(b_plu)); END IF;
  IF b_mj  IS NOT NULL THEN r := r || jsonb_build_object('meteo_journaliere', dwh.sp_load_meteo_journaliere(b_mj)); END IF;

  -- 4. Ponts spatiaux + découpage territorial (frontières, cf. 11_territoire_localisation.sql)
  r := r || jsonb_build_object('ponts', dwh.sp_calcul_ponts());
  IF v_territoire OR NOT EXISTS (SELECT 1 FROM dwh.dim_territoire) THEN
    r := r || jsonb_build_object('territoire', dwh.sp_construire_territoire());
  END IF;

  -- 5. Marquer les batches intégrés
  UPDATE meta.batch SET statut = 'integre', termine_le = now()
   WHERE statut = 'stage' AND batch_id = ANY(ARRAY[b_pop,b_rg,b_ind,b_vil,b_eco,b_san,b_mar,b_bp,b_be,b_rou,b_cli,b_plu,b_mj,b_acx]);

  RETURN r;
END $$;

-- -----------------------------------------------------------------------------
-- Refresh des vues matérialisées
--   * CONCURRENTLY : les lectures (carte, chatbot) ne sont jamais bloquées
--   * 1ʳᵉ fois (MV non peuplée) : refresh normal obligatoire
--   * verrou consultatif : deux refresh ne se chevauchent jamais
--   * SECURITY DEFINER : l'ETL peut rafraîchir sans être propriétaire des MV
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS meta.refresh_log (
    id bigserial PRIMARY KEY, vue text NOT NULL, mode text NOT NULL,
    duree_ms integer, rafraichi_le timestamptz NOT NULL DEFAULT now()
);

CREATE OR REPLACE FUNCTION mart.sp_refresh(p_concurrent boolean DEFAULT true)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v text; t0 timestamptz; r jsonb := '{}'; v_mode text;
  -- ordre de dépendance : mv_kpi_commune lit mv_douar_profil
  vues text[] := ARRAY['mart.mv_douar_profil','mart.mv_kpi_commune','mart.mv_couche_points','mart.mv_interventions_mensuel'];
BEGIN
  IF NOT pg_try_advisory_xact_lock(hashtext('mart.sp_refresh')) THEN
    RETURN jsonb_build_object('statut','deja_en_cours');
  END IF;
  FOREACH v IN ARRAY vues LOOP
    t0 := clock_timestamp();
    IF p_concurrent AND (SELECT ispopulated FROM pg_matviews WHERE schemaname||'.'||matviewname = v) THEN
      EXECUTE 'REFRESH MATERIALIZED VIEW CONCURRENTLY ' || v; v_mode := 'concurrent';
    ELSE
      EXECUTE 'REFRESH MATERIALIZED VIEW ' || v; v_mode := 'complet';
    END IF;
    INSERT INTO meta.refresh_log (vue, mode, duree_ms)
    VALUES (v, v_mode, (extract(epoch FROM clock_timestamp() - t0)*1000)::int);
    r := r || jsonb_build_object(v, v_mode);
  END LOOP;
  RETURN r;
END $$;
REVOKE ALL ON FUNCTION mart.sp_refresh(boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION mart.sp_refresh(boolean) TO rl_etl;

-- -----------------------------------------------------------------------------
-- Planification (optionnelle) avec pg_cron :
--   CREATE EXTENSION pg_cron;
--   SELECT cron.schedule('sync_app',     '*/10 * * * *', $$SELECT dwh.sp_sync_app()$$);
--   SELECT cron.schedule('refresh_mart', '*/15 * * * *', $$SELECT mart.sp_refresh(true)$$);
-- Le chargement des fichiers / météo / ML est lancé par etl/run_pipeline.py.
-- -----------------------------------------------------------------------------

GRANT SELECT ON meta.refresh_log TO rl_backend, rl_bi;
