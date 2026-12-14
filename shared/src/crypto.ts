import crypto from "node:crypto";

const ENCRYPTION_VERSION = "v1";
const IV_LENGTH = 12;
const AUTH_TAG_LENGTH = 16;

/**
 * Derives a 32-byte AES-256 key from CONFIG_ENCRYPTION_KEY.
 * Supports 64-char hex, 44-char base64 (32 bytes), or arbitrary passphrase (HKDF-SHA256).
 */
export function resolveEncryptionKey(rawKey = process.env.CONFIG_ENCRYPTION_KEY): Buffer {
  const trimmed = rawKey?.trim() ?? "";
  if (!trimmed) {
    throw new Error(
      "CONFIG_ENCRYPTION_KEY environment variable is required to encrypt or decrypt database credentials."
    );
  }

  if (/^[0-9a-fA-F]{64}$/.test(trimmed)) {
    return Buffer.from(trimmed, "hex");
  }

  const base64Candidate = Buffer.from(trimmed, "base64");
  if (base64Candidate.length === 32 && base64Candidate.toString("base64").replace(/=+$/, "") === trimmed.replace(/=+$/, "")) {
    return base64Candidate;
  }

  // Deterministically derive a 32-byte key from a passphrase using HKDF-SHA256
  return Buffer.from(
    crypto.hkdfSync(
      "sha256",
      Buffer.from(trimmed, "utf8"),
      Buffer.from("mcp-plug-and-play-salt-v1", "utf8"),
      Buffer.from("db-password-encryption", "utf8"),
      32
    )
  );
}

export function encryptSecret(plaintext: string, rawKey?: string): string {
  const key = resolveEncryptionKey(rawKey);
  const iv = crypto.randomBytes(IV_LENGTH);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv, {
    authTagLength: AUTH_TAG_LENGTH,
  });

  const encrypted = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const authTag = cipher.getAuthTag();

  return [
    ENCRYPTION_VERSION,
    iv.toString("base64"),
    authTag.toString("base64"),
    encrypted.toString("base64"),
  ].join(":");
}

export function decryptSecret(payload: string, rawKey?: string): string {
  const parts = payload.split(":");
  if (parts.length !== 4 || parts[0] !== ENCRYPTION_VERSION) {
    throw new Error("Invalid encrypted credential format.");
  }

  const [, ivB64, tagB64, ciphertextB64] = parts;
  const key = resolveEncryptionKey(rawKey);
  const iv = Buffer.from(ivB64, "base64");
  const authTag = Buffer.from(tagB64, "base64");
  const ciphertext = Buffer.from(ciphertextB64, "base64");

  if (iv.length !== IV_LENGTH || authTag.length !== AUTH_TAG_LENGTH) {
    throw new Error("Corrupted encrypted credential metadata.");
  }

  const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv, {
    authTagLength: AUTH_TAG_LENGTH,
  });
  decipher.setAuthTag(authTag);

  const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  return decrypted.toString("utf8");
}
