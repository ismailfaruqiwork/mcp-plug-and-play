import pg from "pg";
import {
  prepareLimitedSql,
  validateReadOnlyQuery,
} from "../sql-guard.js";
import {
  ColumnInfo,
  ConnectionTestResult,
  QueryResult,
  ResolvedConfig,
  TableInfo,
} from "../types.js";
import { DatabaseAdapter, splitSchemaAndTable } from "./base.js";

const { Pool } = pg;

export class PostgresAdapter implements DatabaseAdapter {
  readonly dbType = "postgres";
  private pool: pg.Pool | null = null;
  private sslFallbackUsed = false;

  constructor(private readonly config: ResolvedConfig) {}

  private buildPool(useSsl: boolean): pg.Pool {
    return new Pool({
      host: this.config.host,
      port: this.config.port,
      database: this.config.database,
      user: this.config.username,
      password: this.config.password,
      connectionTimeoutMillis: this.config.connectTimeoutMs,
      query_timeout: Math.max(this.config.connectTimeoutMs, 15000),
      max: 5,
      idleTimeoutMillis: 30000,
      ssl: useSsl ? { rejectUnauthorized: false } : false,
    });
  }

  private async getPool(): Promise<pg.Pool> {
    if (this.pool) {
      return this.pool;
    }
    const wantSsl =
      this.config.sslMode === "require" ||
      (this.config.sslMode === "prefer" && !this.sslFallbackUsed);
    this.pool = this.buildPool(wantSsl);
    return this.pool;
  }

  private async withClient<T>(fn: (client: pg.PoolClient) => Promise<T>): Promise<T> {
    try {
      const pool = await this.getPool();
      const client = await pool.connect();
      try {
        return await fn(client);
      } finally {
        client.release();
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (
        this.config.sslMode === "prefer" &&
        !this.sslFallbackUsed &&
        msg.toLowerCase().includes("does not support ssl")
      ) {
        this.sslFallbackUsed = true;
        if (this.pool) {
          await this.pool.end().catch(() => {});
          this.pool = null;
        }
        const pool = await this.getPool();
        const client = await pool.connect();
        try {
          return await fn(client);
        } finally {
          client.release();
        }
      }
      throw err;
    }
  }

  async testConnection(): Promise<ConnectionTestResult> {
    const start = Date.now();
    try {
      const result = await this.withClient(async (client) => {
        const res = await client.query<{ ok: number; server_version: string }>(
          "SELECT 1 AS ok, version() AS server_version"
        );
        return res.rows[0];
      });
      return {
        ok: true,
        dbType: "postgres",
        latencyMs: Date.now() - start,
        serverVersion: result?.server_version?.split(",")[0] ?? "PostgreSQL",
        message: "Successfully connected to PostgreSQL and executed SELECT 1.",
      };
    } catch (err) {
      return {
        ok: false,
        dbType: "postgres",
        latencyMs: Date.now() - start,
        message: "PostgreSQL connection test failed.",
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  async listTables(schema?: string | null): Promise<TableInfo[]> {
    return this.withClient(async (client) => {
      const cleanSchema = schema?.trim() || null;
      const sql = cleanSchema
        ? `
          SELECT table_schema AS schema, table_name AS name, table_type AS type
          FROM information_schema.tables
          WHERE table_type = 'BASE TABLE'
            AND table_schema = $1
          ORDER BY table_schema, table_name
        `
        : `
          SELECT table_schema AS schema, table_name AS name, table_type AS type
          FROM information_schema.tables
          WHERE table_type = 'BASE TABLE'
            AND table_schema NOT IN ('pg_catalog', 'information_schema')
          ORDER BY table_schema, table_name
        `;
      const res = await client.query<TableInfo>(sql, cleanSchema ? [cleanSchema] : []);
      return res.rows;
    });
  }

  async describeTable(tableName: string, schema?: string | null): Promise<ColumnInfo[]> {
    const parsed = splitSchemaAndTable(tableName, schema);
    return this.withClient(async (client) => {
      const targetSchema = parsed.schema || "public";
      const sql = `
        SELECT
          c.column_name AS name,
          c.data_type AS data_type,
          (c.is_nullable = 'YES') AS is_nullable,
          c.column_default AS column_default,
          EXISTS (
            SELECT 1
            FROM information_schema.table_constraints tc
            JOIN information_schema.key_column_usage kcu
              ON tc.constraint_name = kcu.constraint_name
             AND tc.table_schema = kcu.table_schema
            WHERE tc.constraint_type = 'PRIMARY KEY'
              AND tc.table_schema = c.table_schema
              AND tc.table_name = c.table_name
              AND kcu.column_name = c.column_name
          ) AS is_primary_key
        FROM information_schema.columns c
        WHERE c.table_schema = $1
          AND c.table_name = $2
        ORDER BY c.ordinal_position
      `;
      const res = await client.query<ColumnInfo>(sql, [targetSchema, parsed.table]);
      if (res.rows.length === 0) {
        throw new Error(
          `Table "${targetSchema}.${parsed.table}" was not found or is not accessible.`
        );
      }
      return res.rows;
    });
  }

  async runReadOnlyQuery(sql: string, limit: number): Promise<QueryResult> {
    const validation = validateReadOnlyQuery(sql);
    if (!validation.valid) {
      throw new Error(validation.error || "Query rejected by read-only SQL guard.");
    }

    const effectiveLimit = Math.min(Math.max(1, Math.floor(limit || 25)), this.config.maxRows);
    const executableSql = prepareLimitedSql(validation, effectiveLimit);
    const timeoutMs = Math.max(this.config.connectTimeoutMs, 15000);

    return this.withClient(async (client) => {
      await client.query("BEGIN READ ONLY");
      try {
        await client.query(`SET LOCAL statement_timeout = ${timeoutMs}`);
        const res = await client.query(executableSql);
        await client.query("COMMIT");

        const rawRows = (res.rows ?? []) as Record<string, unknown>[];
        const truncated = rawRows.length > effectiveLimit;
        const rows = rawRows.slice(0, effectiveLimit);
        const columns =
          res.fields?.length > 0
            ? res.fields.map((f) => f.name)
            : rows.length > 0
              ? Object.keys(rows[0])
              : [];

        return {
          columns,
          row_count: rows.length,
          rows,
          limit_applied: effectiveLimit,
          truncated,
        };
      } catch (err) {
        await client.query("ROLLBACK").catch(() => {});
        throw err;
      }
    });
  }

  async close(): Promise<void> {
    if (this.pool) {
      await this.pool.end().catch(() => {});
      this.pool = null;
    }
  }
}
