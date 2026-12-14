import fs from "node:fs";
import path from "node:path";
import { decryptSecret, encryptSecret } from "./crypto.js";
import {
  ConfigUpdateInput,
  ConfigUpdateInputSchema,
  DEFAULT_PORTS,
  DbType,
  DbTypeSchema,
  MaskedConfig,
  PASSWORD_MASK,
  ResolvedConfig,
  SslMode,
  SslModeSchema,
  StoredConfig,
} from "./types.js";

export function getConfigStorePath(): string {
  return process.env.CONFIG_STORE_PATH?.trim() || path.resolve(process.cwd(), "data/config.json");
}

function parseIntEnv(value: string | undefined, fallback: number): number {
  if (!value) return fallback;
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

export function getEnvFallbackConfig(): ResolvedConfig {
  const dbTypeResult = DbTypeSchema.safeParse(process.env.DB_TYPE?.trim().toLowerCase());
  const dbType: DbType = dbTypeResult.success ? dbTypeResult.data : "postgres";

  const sslResult = SslModeSchema.safeParse(process.env.DB_SSL_MODE?.trim().toLowerCase());
  const sslMode: SslMode = sslResult.success ? sslResult.data : "prefer";

  return {
    dbType,
    host: process.env.DB_HOST?.trim() || "host.docker.internal",
    port: parseIntEnv(process.env.DB_PORT, DEFAULT_PORTS[dbType]),
    database: process.env.DB_NAME?.trim() || "app_db",
    username: process.env.DB_USER?.trim() || "mcp_readonly",
    password: process.env.DB_PASSWORD ?? "",
    sslMode,
    connectTimeoutMs: parseIntEnv(process.env.DB_CONNECT_TIMEOUT_MS, 5000),
    mcpPublicUrl: process.env.MCP_SERVER_PUBLIC_URL?.trim() || "http://localhost:3001/mcp",
    maxRows: parseIntEnv(process.env.MCP_MAX_ROWS, 100),
    readOnly: true,
    updatedAt: new Date(0).toISOString(),
    source: "env",
  };
}

export function readStoredConfigFile(configPath = getConfigStorePath()): StoredConfig | null {
  if (!fs.existsSync(configPath)) {
    return null;
  }
  const raw = fs.readFileSync(configPath, "utf8");
  if (!raw.trim()) {
    return null;
  }
  const parsed = JSON.parse(raw) as StoredConfig;
  return parsed;
}

/**
 * Loads the active configuration dynamically from the shared config store if present,
 * falling back to environment variables otherwise.
 */
export function loadActiveConfig(configPath = getConfigStorePath()): ResolvedConfig {
  const stored = readStoredConfigFile(configPath);
  if (!stored) {
    return getEnvFallbackConfig();
  }

  let password = "";
  if (stored.encryptedPassword) {
    password = decryptSecret(stored.encryptedPassword);
  }

  return {
    dbType: stored.dbType,
    host: stored.host,
    port: stored.port,
    database: stored.database,
    username: stored.username,
    password,
    sslMode: stored.sslMode,
    connectTimeoutMs: stored.connectTimeoutMs,
    mcpPublicUrl: stored.mcpPublicUrl,
    maxRows: stored.maxRows,
    readOnly: true,
    updatedAt: stored.updatedAt,
    source: "file",
  };
}

export function toMaskedConfig(config: ResolvedConfig): MaskedConfig {
  const hasPassword = config.password.length > 0;
  return {
    dbType: config.dbType,
    host: config.host,
    port: config.port,
    database: config.database,
    username: config.username,
    hasPassword,
    passwordMask: hasPassword ? PASSWORD_MASK : "",
    sslMode: config.sslMode,
    connectTimeoutMs: config.connectTimeoutMs,
    mcpPublicUrl: config.mcpPublicUrl,
    maxRows: config.maxRows,
    readOnly: true,
    updatedAt: config.updatedAt,
    source: config.source,
  };
}

export function getMaskedConfig(configPath = getConfigStorePath()): MaskedConfig {
  return toMaskedConfig(loadActiveConfig(configPath));
}

/**
 * Saves configuration atomically to the shared store.
 * Only overwrites the stored password if a new non-empty, non-mask password is submitted.
 */
export function saveConfig(
  rawInput: ConfigUpdateInput,
  configPath = getConfigStorePath()
): MaskedConfig {
  const input = ConfigUpdateInputSchema.parse(rawInput);
  const existing = readStoredConfigFile(configPath);

  let encryptedPassword: string | null = existing?.encryptedPassword ?? null;
  const submittedPassword = input.password;

  if (submittedPassword !== undefined && submittedPassword.length > 0 && submittedPassword !== PASSWORD_MASK) {
    encryptedPassword = encryptSecret(submittedPassword);
  } else if (!existing && process.env.DB_PASSWORD) {
    // Preserve env fallback password if saving initial config without typing password again
    encryptedPassword = encryptSecret(process.env.DB_PASSWORD);
  }

  const stored: StoredConfig = {
    version: 1,
    dbType: input.dbType,
    host: input.host,
    port: input.port,
    database: input.database,
    username: input.username,
    encryptedPassword,
    sslMode: input.sslMode,
    connectTimeoutMs: input.connectTimeoutMs,
    mcpPublicUrl: input.mcpPublicUrl,
    maxRows: input.maxRows,
    readOnly: true,
    updatedAt: new Date().toISOString(),
  };

  const dir = path.dirname(configPath);
  fs.mkdirSync(dir, { recursive: true });

  const tmpPath = `${configPath}.tmp.${process.pid}.${Date.now()}`;
  fs.writeFileSync(tmpPath, JSON.stringify(stored, null, 2), { encoding: "utf8", mode: 0o600 });
  fs.renameSync(tmpPath, configPath);

  return toMaskedConfig(loadActiveConfig(configPath));
}
