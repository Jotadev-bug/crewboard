-- Roles of the production database (PROJECT.md 13.5). Run by psql as the superuser, before the
-- migrations and again after them. Safe to repeat, and it also takes over a database whose tables
-- still belong to the superuser.
--   crewboard_owner  owns the database and the schema; only the migrator logs in as it.
--   crewboard_app    the API: DML only, and it cannot change or delete the audit log.
\set ON_ERROR_STOP on
\getenv owner_password DB_OWNER_PASSWORD
\getenv app_password DB_APP_PASSWORD

BEGIN;

SELECT format('CREATE ROLE %I', name)
FROM unnest(ARRAY['crewboard_owner', 'crewboard_app']) AS name
WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = name)
\gexec

ALTER ROLE crewboard_owner LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS
  PASSWORD :'owner_password';
ALTER ROLE crewboard_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS
  PASSWORD :'app_password';

SELECT format('ALTER DATABASE %I OWNER TO crewboard_owner', current_database())
\gexec

SELECT format('ALTER SCHEMA %I OWNER TO crewboard_owner', nspname)
FROM pg_namespace
WHERE nspname = 'drizzle'
\gexec

-- Tables first: the sequences of their columns follow them and cannot be moved on their own.
SELECT format('ALTER TABLE %s OWNER TO crewboard_owner', c.oid::regclass)
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname IN ('public', 'drizzle') AND c.relkind IN ('r', 'p')
  AND pg_get_userbyid(c.relowner) <> 'crewboard_owner'
\gexec

GRANT USAGE ON SCHEMA public TO crewboard_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO crewboard_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO crewboard_app;
ALTER DEFAULT PRIVILEGES FOR ROLE crewboard_owner IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO crewboard_app;
ALTER DEFAULT PRIVILEGES FOR ROLE crewboard_owner IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO crewboard_app;

-- The table does not exist before the first migration.
SELECT 'REVOKE UPDATE, DELETE, TRUNCATE ON public.audit_entries FROM crewboard_app'
WHERE to_regclass('public.audit_entries') IS NOT NULL
\gexec

COMMIT;
