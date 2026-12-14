-- Create a dedicated read-only MySQL / MariaDB user for the MCP server.
-- Replace 'strong_readonly_password' and 'app_db' as needed.

CREATE USER IF NOT EXISTS 'mcp_readonly'@'%' IDENTIFIED BY 'strong_readonly_password';

-- Grant SELECT-only access to the target database
GRANT SELECT ON app_db.* TO 'mcp_readonly'@'%';

FLUSH PRIVILEGES;
