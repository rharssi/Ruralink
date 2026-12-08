-- =============================================================================
-- RURALINK DWH — 00 : Initialisation (extensions, schémas, rôles)
-- Cible : PostgreSQL 15+ avec PostGIS 3.x
-- Exécution : psql -d ruralink -f sql/00_init.sql   (en superutilisateur / owner)
-- =============================================================================

CREATE EXTENSION IF NOT EXISTS postgis;     -- géographie, distances, KNN
CREATE EXTENSION IF NOT EXISTS pg_trgm;     -- recherche floue (noms de douars)
CREATE EXTENSION IF NOT EXISTS unaccent;    -- recherche insensible aux accents
CREATE EXTENSION IF NOT EXISTS pgcrypto;    -- gen_random_uuid(), digest()

-- -----------------------------------------------------------------------------
-- Schémas
--   meta    : batches de chargement, watermarks, paramètres, journaux
--   staging : données brutes (JSONB), 1 ligne = 1 ligne de fichier source
--   ref     : référentiels partagés app/DWH (types, niveaux, statuts, douars)
--   dwh     : modèle dimensionnel (dimensions + faits), historisé
--   app     : base opérationnelle de l'application (OLTP)
--   ml      : vues de features / labels pour les modèles
--   mart    : vues & vues matérialisées prêtes pour carte / dashboard
--   api     : fonctions exposées au backend et au chatbot (seule surface du chatbot)
-- -----------------------------------------------------------------------------
CREATE SCHEMA IF NOT EXISTS meta;
CREATE SCHEMA IF NOT EXISTS staging;
CREATE SCHEMA IF NOT EXISTS ref;
CREATE SCHEMA IF NOT EXISTS dwh;
CREATE SCHEMA IF NOT EXISTS app;
CREATE SCHEMA IF NOT EXISTS ml;
CREATE SCHEMA IF NOT EXISTS mart;
CREATE SCHEMA IF NOT EXISTS api;

-- -----------------------------------------------------------------------------
-- Rôles (groupes NOLOGIN). Créer ensuite les comptes LOGIN qui en héritent :
--   CREATE ROLE ruralink_etl     LOGIN PASSWORD '...' IN ROLE rl_etl;
--   CREATE ROLE ruralink_backend LOGIN PASSWORD '...' IN ROLE rl_backend;
--   CREATE ROLE ruralink_chatbot LOGIN PASSWORD '...' IN ROLE rl_chatbot;
-- -----------------------------------------------------------------------------
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'rl_etl')     THEN CREATE ROLE rl_etl     NOLOGIN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'rl_backend') THEN CREATE ROLE rl_backend NOLOGIN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'rl_chatbot') THEN CREATE ROLE rl_chatbot NOLOGIN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'rl_bi')      THEN CREATE ROLE rl_bi      NOLOGIN; END IF;
END $$;

-- ATTENTION : les paramètres (ALTER ROLE ... SET) ne sont PAS hérités des rôles
-- groupes. À appliquer sur les comptes LOGIN, par exemple :
--   ALTER ROLE ruralink_chatbot SET statement_timeout = '3s';
--   ALTER ROLE ruralink_chatbot SET default_transaction_read_only = on;
--   ALTER ROLE ruralink_backend SET statement_timeout = '15s';
-- (Les fonctions api.chat_* posent aussi leur propre statement_timeout.)
