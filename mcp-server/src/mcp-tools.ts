import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import {
  DynamicAdapterManager,
  loadActiveConfig,
  validateReadOnlyQuery,
} from "@mcp-plug/shared";

export function createDatabaseMcpServer(adapterManager: DynamicAdapterManager): McpServer {
  const server = new McpServer({
    name: "plug-and-play-database-mcp",
    version: "1.0.0",
  });

  server.tool(
    "list_tables",
    "List accessible base tables in the currently configured SQL database.",
    {
      schema: z
        .string()
        .nullable()
        .optional()
        .describe("Optional schema/database name to filter tables."),
    },
    async ({ schema }) => {
      try {
        const config = loadActiveConfig();
        const adapter = await adapterManager.getAdapter(config);
        const tables = await adapter.listTables(schema);
        const payload = {
          db_type: config.dbType,
          database: config.database,
          schema_filter: schema ?? null,
          table_count: tables.length,
          tables,
        };
        return {
          content: [{ type: "text", text: JSON.stringify(payload, null, 2) }],
        };
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return {
          isError: true,
          content: [{ type: "text", text: `list_tables error: ${message}` }],
        };
      }
    }
  );

  server.tool(
    "describe_table",
    "Return column names, data types, nullability, defaults, and primary key flags for a table.",
    {
      table_name: z
        .string()
        .min(1)
        .describe("Table name (or schema.table_name) to inspect."),
      schema: z
        .string()
        .nullable()
        .optional()
        .describe("Optional schema/database name (defaults to public in Postgres or active DB in MySQL)."),
    },
    async ({ table_name, schema }) => {
      try {
        const config = loadActiveConfig();
        const adapter = await adapterManager.getAdapter(config);
        const columns = await adapter.describeTable(table_name, schema);
        const payload = {
          db_type: config.dbType,
          database: config.database,
          table_name,
          schema: schema ?? null,
          column_count: columns.length,
          columns,
        };
        return {
          content: [{ type: "text", text: JSON.stringify(payload, null, 2) }],
        };
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return {
          isError: true,
          content: [{ type: "text", text: `describe_table error: ${message}` }],
        };
      }
    }
  );

  server.tool(
    "run_readonly_query",
    "Execute a strictly read-only SQL query (SELECT, WITH, or EXPLAIN) with automatic row capping.",
    {
      sql: z
        .string()
        .min(1)
        .describe("Single read-only SQL query starting with SELECT, WITH, or EXPLAIN."),
      limit: z
        .number()
        .int()
        .min(1)
        .max(1000)
        .optional()
        .default(25)
        .describe("Maximum rows to return (capped by server MCP_MAX_ROWS, default 25, max 100)."),
    },
    async ({ sql, limit }) => {
      try {
        const validation = validateReadOnlyQuery(sql);
        if (!validation.valid) {
          return {
            isError: true,
            content: [
              {
                type: "text",
                text: `Query rejected: ${validation.error}`,
              },
            ],
          };
        }

        const config = loadActiveConfig();
        const adapter = await adapterManager.getAdapter(config);
        const result = await adapter.runReadOnlyQuery(sql, limit ?? 25);

        return {
          content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
        };
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return {
          isError: true,
          content: [{ type: "text", text: `run_readonly_query error: ${message}` }],
        };
      }
    }
  );

  return server;
}
