import { ConnectionTestResult, ResolvedConfig } from "../types.js";
import { AdapterFactory, DatabaseAdapter, getConfigFingerprint } from "./base.js";
import { MySqlAdapter } from "./mysql.js";
import { PostgresAdapter } from "./postgres.js";

const adapterRegistry = new Map<string, AdapterFactory>([
  ["postgres", (config) => new PostgresAdapter(config)],
  ["mysql", (config) => new MySqlAdapter(config)],
]);

/**
 * Registers an additional SQL engine adapter at runtime (plug-and-play extensibility).
 */
export function registerDatabaseAdapter(dbType: string, factory: AdapterFactory): void {
  adapterRegistry.set(dbType.toLowerCase(), factory);
}

export function getRegisteredDbTypes(): string[] {
  return Array.from(adapterRegistry.keys());
}

export function createDatabaseAdapter(config: ResolvedConfig): DatabaseAdapter {
  const factory = adapterRegistry.get(config.dbType.toLowerCase());
  if (!factory) {
    throw new Error(
      `Unsupported DB_TYPE "${config.dbType}". Supported engines: ${getRegisteredDbTypes().join(", ")}.`
    );
  }
  return factory(config);
}

/**
 * Tests a database configuration with a live SELECT 1 query and tears down the temporary pool.
 */
export async function testDatabaseConnection(
  config: ResolvedConfig
): Promise<ConnectionTestResult> {
  const adapter = createDatabaseAdapter(config);
  try {
    return await adapter.testConnection();
  } finally {
    await adapter.close();
  }
}

/**
 * Caches an active DatabaseAdapter and automatically recreates it when the
 * underlying configuration changes on disk or in environment variables.
 */
export class DynamicAdapterManager {
  private currentFingerprint: string | null = null;
  private currentAdapter: DatabaseAdapter | null = null;

  async getAdapter(config: ResolvedConfig): Promise<DatabaseAdapter> {
    const nextFingerprint = getConfigFingerprint(config);
    if (this.currentAdapter && this.currentFingerprint === nextFingerprint) {
      return this.currentAdapter;
    }

    if (this.currentAdapter) {
      await this.currentAdapter.close().catch(() => {});
      this.currentAdapter = null;
    }

    const nextAdapter = createDatabaseAdapter(config);
    this.currentAdapter = nextAdapter;
    this.currentFingerprint = nextFingerprint;
    return nextAdapter;
  }

  async close(): Promise<void> {
    if (this.currentAdapter) {
      await this.currentAdapter.close().catch(() => {});
      this.currentAdapter = null;
      this.currentFingerprint = null;
    }
  }
}
