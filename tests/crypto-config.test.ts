import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  PASSWORD_MASK,
  decryptSecret,
  encryptSecret,
  getMaskedConfig,
  loadActiveConfig,
  saveConfig,
} from "@mcp-plug/shared";

describe("crypto and config-store", () => {
  it("encrypts and decrypts secrets with AES-256-GCM", () => {
    const key = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
    const cipher = encryptSecret("super-secret-db-pass!", key);
    assert.ok(cipher.startsWith("v1:"));
    assert.notEqual(cipher.includes("super-secret"), true);
    assert.equal(decryptSecret(cipher, key), "super-secret-db-pass!");
  });

  it("persists encrypted config, masks GET responses, and preserves password when omitted", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-cfg-test-"));
    const cfgPath = path.join(tmpDir, "config.json");
    process.env.CONFIG_ENCRYPTION_KEY =
      "abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789";

    try {
      const saved1 = saveConfig(
        {
          dbType: "mysql",
          host: "db.internal",
          port: 3306,
          database: "analytics",
          username: "readonly_usr",
          password: "my-db-password-123",
          sslMode: "require",
          connectTimeoutMs: 4000,
          mcpPublicUrl: "http://localhost:3001/mcp",
          maxRows: 50,
        },
        cfgPath
      );

      assert.equal(saved1.hasPassword, true);
      assert.equal(saved1.passwordMask, PASSWORD_MASK);
      assert.equal("password" in saved1, false);

      // Update host without re-submitting password -> existing password must be preserved
      const saved2 = saveConfig(
        {
          dbType: "mysql",
          host: "db2.internal",
          port: 3306,
          database: "analytics",
          username: "readonly_usr",
          password: "",
          sslMode: "require",
          connectTimeoutMs: 4000,
          mcpPublicUrl: "http://localhost:3001/mcp",
          maxRows: 75,
        },
        cfgPath
      );

      assert.equal(saved2.host, "db2.internal");
      assert.equal(saved2.hasPassword, true);

      const resolved = loadActiveConfig(cfgPath);
      assert.equal(resolved.password, "my-db-password-123");
      assert.equal(resolved.maxRows, 75);

      const masked = getMaskedConfig(cfgPath);
      assert.equal(masked.passwordMask, PASSWORD_MASK);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
