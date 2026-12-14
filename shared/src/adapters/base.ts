import crypto from "node:crypto";
import {
  ColumnInfo,
  ConnectionTestResult,
  QueryResult,
  ResolvedConfig,
  TableInfo,
} from "../types.js";

export interface DatabaseAdapter {
  readonly dbType: string;
  testConnection(): Promise<ConnectionTestResult>;
  listTables(schema?: string | null): Promise<TableInfo[]>;
  describeTable(tableName: string, schema?: string | null): Promise<ColumnInfo[]>;
  runReadOnlyQuery(sql: string, limit: number): Promise<QueryResult>;
  close(): Promise<void>;
}

export type AdapterFactory = (config: ResolvedConfig) => DatabaseAdapter;

/**
 * Generates a deterministic fingerprint of connection-relevant config fields
 * so the MCP server automatically swaps database pools when settings change.
 */
export function getConfigFingerprint(config: ResolvedConfig): string {
  return crypto
    .createHash("sha256")
    .update(
      JSON.stringify({
        dbType: config.dbType,
        host: config.host,
        port: config.port,
        database: config.database,
        username: config.username,
        password: config.password,
        sslMode: config.sslMode,
        connectTimeoutMs: config.connectTimeoutMs,
        maxRows: config.maxRows,
      })
    )
    .digest("hex");
}

export function splitSchemaAndTable(
  tableName: string,
  explicitSchema?: string | null
): { schema: string | null; table: string } {
  const trimmed = tableName.trim();
  if (!explicitSchema && trimmed.includes(".")) {
    const [maybeSchema, ...rest] = trimmed.split(".");
    const cleanTable = rest.join(".").replace(/^["`]|["`]$/g, "");
    const cleanSchema = maybeSchema.replace(/^["`]|["`]$/g, "");
    if (cleanSchema && cleanTable) {
      return { schema: cleanSchema, table: cleanTable };
    }
  }
  return {
    schema: explicitSchema?.trim() || null,
    table: trimmed.replace(/^["`]|["`]$/g, ""),
  };
}
