-- Run via psql as the bootstrap administrator against the intended database.
-- Rehearse on a restore first. Changes ownership/grants, never application rows.
-- MIGRATION_DB_PASSWORD arrives through the environment, never CLI arguments.
\set ON_ERROR_STOP on
\set VERBOSITY terse
\getenv migration_password MIGRATION_DB_PASSWORD
\if :{?migration_password}
\else
  \echo 'BLOCKED: MIGRATION_DB_PASSWORD is required'
  \quit 2
\endif
SELECT length(:'migration_password') >= 32 AS password_ok \gset
\if :password_ok
\else
  \echo 'BLOCKED: migration password must contain at least 32 characters'
  \quit 2
\endif
SELECT current_database() AS target_database \gset
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';
SET LOCAL log_statement = 'none';
SET LOCAL log_min_error_statement = 'panic';
SELECT pg_advisory_xact_lock(hashtext('jamanvaar-role-split'));
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='jamanvaar_app') THEN
    RAISE EXCEPTION 'Expected existing application role';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_database WHERE datdba=(SELECT oid FROM pg_roles WHERE rolname='jamanvaar_app') AND datname<>current_database()) THEN
    RAISE EXCEPTION 'Application role owns another database; review ownership manually';
  END IF;
END $$;
SELECT 'CREATE ROLE jamanvaar_migrator LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE'
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='jamanvaar_migrator') \gexec
ALTER ROLE jamanvaar_migrator LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE PASSWORD :'migration_password';
ALTER ROLE jamanvaar_app NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
REVOKE jamanvaar_migrator FROM jamanvaar_app;
REASSIGN OWNED BY jamanvaar_app TO jamanvaar_migrator;
ALTER DATABASE :"target_database" OWNER TO jamanvaar_migrator;
ALTER SCHEMA public OWNER TO jamanvaar_migrator;
REVOKE ALL ON DATABASE :"target_database" FROM PUBLIC;
REVOKE ALL ON DATABASE :"target_database" FROM jamanvaar_app;
GRANT CONNECT ON DATABASE :"target_database" TO jamanvaar_app;
REVOKE ALL ON SCHEMA public FROM PUBLIC;
REVOKE ALL ON SCHEMA public FROM jamanvaar_app;
GRANT USAGE ON SCHEMA public TO jamanvaar_app;
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM jamanvaar_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO jamanvaar_app;
REVOKE ALL ON TABLE public._prisma_migrations FROM jamanvaar_app;
-- The API's fail-fast schema-version check reads migration names at startup.
GRANT SELECT ON TABLE public._prisma_migrations TO jamanvaar_app;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM jamanvaar_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO jamanvaar_app;
REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA public FROM PUBLIC;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO jamanvaar_app;
ALTER DEFAULT PRIVILEGES FOR ROLE jamanvaar_migrator IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO jamanvaar_app;
ALTER DEFAULT PRIVILEGES FOR ROLE jamanvaar_migrator IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO jamanvaar_app;
ALTER DEFAULT PRIVILEGES FOR ROLE jamanvaar_migrator IN SCHEMA public
  REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;
ALTER DEFAULT PRIVILEGES FOR ROLE jamanvaar_migrator IN SCHEMA public
  GRANT EXECUTE ON FUNCTIONS TO jamanvaar_app;
-- Runtime is not a member of this role. Data migrations use the existing explicit
-- platform policy context, while runtime retains application-controlled scoping.
ALTER ROLE jamanvaar_migrator IN DATABASE :"target_database" SET app.is_platform_context = 'true';
COMMIT;
\unset migration_password
\echo 'PASS: ownership transferred; runtime has DML only and no migration membership'
