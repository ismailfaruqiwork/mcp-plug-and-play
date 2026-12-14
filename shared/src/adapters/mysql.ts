import mysql from "mysql2/promise";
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

export class MySqlAdapter implements DatabaseAdapter {
  readonly dbType = "mysql";
  private pool: mysql.Pool | null = null;
  private sslFallbackUsed = false;

  constructor(private readonly config: ResolvedConfig) {}

  private buildPool(useSsl: boolean): mysql.Pool {
    return mysql.createPool({
      host: this.config.host,
      port: this.config.port,
      database: this.config.database,
      user: this.config.username,
      password: this.config.password,
      connectTimeout: this.config.connectTimeoutMs,
      connectionLimit: 5,
      waitForConnections: true,
      ssl: useSsl ? { rejectUnauthorized: false } : undefined,
    });
  }

  private getPool(): mysql.Pool {
    if (this.pool) {
      return this.pool;
    }
    const wantSsl =
      this.config.sslMode === "require" ||
      (this.config.sslMode === "prefer" && !this.sslFallbackUsed);
    this.pool = this.buildPool(wantSsl);
    return this.pool;
  }

  private async withConnection<T>(fn: (conn: mysql.PoolConnection) => Promise<T>): Promise<T> {
    try {
      const pool = this.getPool();
      const conn = await pool.getConnection();
      try {
        return await fn(conn);
      } finally {
        conn.release();
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const code = (err as { code?: string })?.code ?? "";
      if (
        this.config.sslMode === "prefer" &&
        !this.sslFallbackUsed &&
        (code === "HANDSHAKE_NO_SSL_SUPPORT" ||
          msg.toLowerCase().includes("does not support secure connection"))
      ) {
        this.sslFallbackUsed = true;
        if (this.pool) {
          await this.pool.end().catch(() => {});
          this.pool = null;
        }
        const pool = this.getPool();
        const conn = await pool.getConnection();
        try {
          return await fn(conn);
        } finally {
          conn.release();
        }
      }
      throw err;
    }
  }

  async testConnection(): Promise<ConnectionTestResult> {
    const start = Date.now();
    try {
      const row = await this.withConnection(async (conn) => {
        const [rows] = await conn.query<mysql.RowDataPacket[]>({
          sql: "SELECT 1 AS ok, VERSION() AS server_version",
          timeout: this.config.connectTimeoutMs,
        });
        return rows[0];
      });
      return {
        ok: true,
        dbType: "mysql",
        latencyMs: Date.now() - start,
        serverVersion: String(row?.server_version ?? "MySQL"),
        message: "Successfully connected to MySQL and executed SELECT 1.",
      };
    } catch (err) {
      return {
        ok: false,
        dbType: "mysql",
        latencyMs: Date.now() - start,
        message: "MySQL connection test failed.",
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  async listTables(schema?: string | null): Promise<TableInfo[]> {
    const targetSchema = schema?.trim() || this.config.database;
    return this.withConnection(async (conn) => {
      const [rows] = await conn.query<mysql.RowDataPacket[]>({
        sql: `
          SELECT
            TABLE_SCHEMA AS \`schema\`,
            TABLE_NAME AS name,
            TABLE_TYPE AS type
          FROM information_schema.tables
          WHERE TABLE_TYPE = 'BASE TABLE'
            AND TABLE_SCHEMA = ?
          ORDER BY TABLE_SCHEMA, TABLE_NAME
        `,
        values: [targetSchema],
        timeout: Math.max(this.config.connectTimeoutMs, 15000),
      });
      return rows.map((r) => ({
        schema: String(r.schema),
        name: String(r.name),
        type: String(r.type),
      }));
    });
  }

  async describeTable(tableName: string, schema?: string | null): Promise<ColumnInfo[]> {
    const parsed = splitSchemaAndTable(tableName, schema);
    const targetSchema = parsed.schema || this.config.database;
    return this.withConnection(async (conn) => {
      const [rows] = await conn.query<mysql.RowDataPacket[]>({
        sql: `
          SELECT
            COLUMN_NAME AS name,
            COLUMN_TYPE AS data_type,
            IS_NULLABLE AS is_nullable,
            COLUMN_DEFAULT AS column_default,
            COLUMN_KEY AS column_key
          FROM information_schema.columns
          WHERE TABLE_SCHEMA = ?
            AND TABLE_NAME = ?
          ORDER BY ORDINAL_POSITION
        `,
        values: [targetSchema, parsed.table],
        timeout: Math.max(this.config.connectTimeoutMs, 15000),
      });

      if (rows.length === 0) {
        throw new Error(
          `Table "${targetSchema}.${parsed.table}" was not found or is not accessible.`
        );
      }

      return rows.map((r) => ({
        name: String(r.name),
        data_type: String(r.data_type),
        is_nullable: String(r.is_nullable).toUpperCase() === "YES",
        column_default: r.column_default !== null && r.column_default !== undefined
          ? String(r.column_default)
          : null,
        is_primary_key: String(r.column_key).toUpperCase() === "PRI",
      }));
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

    return this.withConnection(async (conn) => {
      await conn.query("START TRANSACTION READ ONLY");
      try {
        const [rawRows, fields] = await conn.query<mysql.RowDataPacket[]>({
          sql: executableSql,
          timeout: timeoutMs,
        });
        await conn.query("COMMIT");

        const allRows = Array.isArray(rawRows)
          ? (rawRows as Record<string, unknown>[])
          : [];
        const truncated = allRows.length > effectiveLimit;
        const rows = allRows.slice(0, effectiveLimit);
        const columns =
          Array.isArray(fields) && fields.length > 0
            ? fields.map((f) => f.name)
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
        await conn.query("ROLLBACK").catch(() => {});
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
