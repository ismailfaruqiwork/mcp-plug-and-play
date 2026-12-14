import { z } from "zod";

export const DbTypeSchema = z.enum(["postgres", "mysql"]);
export type DbType = z.infer<typeof DbTypeSchema>;

export const SslModeSchema = z.enum(["disable", "prefer", "require"]);
export type SslMode = z.infer<typeof SslModeSchema>;

export const DEFAULT_PORTS: Record<DbType, number> = {
  postgres: 5432,
  mysql: 3306,
};

export const PASSWORD_MASK = "********";

export const ConfigUpdateInputSchema = z.object({
  dbType: DbTypeSchema,
  host: z.string().trim().min(1, "Host is required").max(255),
  port: z.coerce.number().int().min(1).max(65535),
  database: z.string().trim().min(1, "Database name is required").max(128),
  username: z.string().trim().min(1, "Username is required").max(128),
  password: z.string().max(1024).optional(),
  sslMode: SslModeSchema.default("prefer"),
  connectTimeoutMs: z.coerce.number().int().min(500).max(60000).default(5000),
  mcpPublicUrl: z.string().trim().min(1).max(512).default("http://localhost:3001/mcp"),
  maxRows: z.coerce.number().int().min(1).max(1000).default(100),
});

export type ConfigUpdateInput = z.infer<typeof ConfigUpdateInputSchema>;

/** Stored representation on disk (password encrypted at rest). */
export interface StoredConfig {
  version: 1;
  dbType: DbType;
  host: string;
  port: number;
  database: string;
  username: string;
  encryptedPassword: string | null;
  sslMode: SslMode;
  connectTimeoutMs: number;
  mcpPublicUrl: string;
  maxRows: number;
  readOnly: true;
  updatedAt: string;
}

/** Resolved runtime configuration with decrypted password for DB connections. */
export interface ResolvedConfig {
  dbType: DbType;
  host: string;
  port: number;
  database: string;
  username: string;
  password: string;
  sslMode: SslMode;
  connectTimeoutMs: number;
  mcpPublicUrl: string;
  maxRows: number;
  readOnly: true;
  updatedAt: string;
  source: "file" | "env";
}

/** Safe API representation returned to the web UI (never exposes raw password). */
export interface MaskedConfig {
  dbType: DbType;
  host: string;
  port: number;
  database: string;
  username: string;
  hasPassword: boolean;
  passwordMask: string;
  sslMode: SslMode;
  connectTimeoutMs: number;
  mcpPublicUrl: string;
  maxRows: number;
  readOnly: true;
  updatedAt: string;
  source: "file" | "env";
}

export interface TableInfo {
  schema: string;
  name: string;
  type: string;
}

export interface ColumnInfo {
  name: string;
  data_type: string;
  is_nullable: boolean;
  column_default: string | null;
  is_primary_key: boolean;
}

export interface QueryResult {
  columns: string[];
  row_count: number;
  rows: Record<string, unknown>[];
  limit_applied: number;
  truncated: boolean;
}

export interface ConnectionTestResult {
  ok: boolean;
  dbType: DbType;
  latencyMs: number;
  serverVersion?: string;
  message: string;
  error?: string;
}
