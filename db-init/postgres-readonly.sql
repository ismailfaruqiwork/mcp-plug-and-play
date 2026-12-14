-- Create a dedicated read-only PostgreSQL role for the MCP server.
-- Replace 'strong_readonly_password' and 'app_db' / 'public' as needed.

CREATE ROLE mcp_readonly WITH LOGIN PASSWORD 'strong_readonly_password' NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;

-- Allow connecting to the target database
GRANT CONNECT ON DATABASE app_db TO mcp_readonly;

-- Connect to app_db before running the schema grants below (\c app_db in psql):
GRANT USAGE ON SCHEMA public TO mcp_readonly;
GRANT SELECT ON ALL TABLES IN SCHEMA public TO mcp_readonly;

-- Automatically grant SELECT on future tables created in the schema
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT ON TABLES TO mcp_readonly;

-- Optional: enforce read-only transactions at the role level as defense-in-depth
ALTER ROLE mcp_readonly SET default_transaction_read_only = on;
