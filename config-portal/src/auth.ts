import crypto from "node:crypto";
import bcrypt from "bcryptjs";
import type { NextFunction, Request, Response } from "express";

export const SESSION_COOKIE_NAME = "mcp_portal_session";
const SESSION_TTL_MS = 12 * 60 * 60 * 1000; // 12 hours

export interface AdminUserRecord {
  username: string;
  passwordHash: string;
}

export interface SessionPayload {
  sub: string;
  iat: number;
  exp: number;
}

export interface AuthManager {
  verifyCredentials(username: string, password: string): Promise<boolean>;
  createSessionToken(username: string): string;
  verifySessionToken(token: string): SessionPayload | null;
  setSessionCookie(res: Response, token: string): void;
  clearSessionCookie(res: Response): void;
  requireAuth(req: Request, res: Response, next: NextFunction): void;
}

export function createAuthManager(options?: {
  adminUsername?: string;
  adminPassword?: string;
  adminPasswordHash?: string;
  sessionSecret?: string;
  cookieSecure?: boolean;
}): AuthManager {
  const adminUsername =
    options?.adminUsername?.trim() || process.env.ADMIN_USERNAME?.trim() || "admin";

  const preHashed =
    options?.adminPasswordHash?.trim() || process.env.ADMIN_PASSWORD_HASH?.trim() || "";
  const plainPassword =
    options?.adminPassword ?? process.env.ADMIN_PASSWORD ?? "";

  let passwordHash = preHashed;
  if (!passwordHash) {
    if (!plainPassword) {
      console.warn(
        "[config-portal] WARNING: Neither ADMIN_PASSWORD_HASH nor ADMIN_PASSWORD is set. Using fallback password 'admin' for local dev only."
      );
      passwordHash = bcrypt.hashSync("admin", 10);
    } else {
      passwordHash = bcrypt.hashSync(plainPassword, 12);
    }
  }

  let sessionSecret =
    options?.sessionSecret?.trim() || process.env.SESSION_SECRET?.trim() || "";
  if (!sessionSecret) {
    sessionSecret = crypto.randomBytes(32).toString("hex");
    console.warn(
      "[config-portal] WARNING: SESSION_SECRET not set; generated ephemeral session key."
    );
  }

  const cookieSecure =
    options?.cookieSecure ?? process.env.COOKIE_SECURE?.toLowerCase() === "true";

  function sign(dataB64: string): string {
    return crypto
      .createHmac("sha256", sessionSecret)
      .update(dataB64)
      .digest("base64url");
  }

  function constantTimeEqual(a: string, b: string): boolean {
    const bufA = Buffer.from(a, "utf8");
    const bufB = Buffer.from(b, "utf8");
    if (bufA.length !== bufB.length) return false;
    return crypto.timingSafeEqual(bufA, bufB);
  }

  async function verifyCredentials(username: string, password: string): Promise<boolean> {
    const userMatches = constantTimeEqual(username.trim(), adminUsername);
    // Always run bcrypt.compare even when username differs to avoid timing oracle
    const passMatches = await bcrypt.compare(password, passwordHash);
    return userMatches && passMatches;
  }

  function createSessionToken(username: string): string {
    const now = Date.now();
    const payload: SessionPayload = {
      sub: username,
      iat: now,
      exp: now + SESSION_TTL_MS,
    };
    const dataB64 = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
    const sig = sign(dataB64);
    return `${dataB64}.${sig}`;
  }

  function verifySessionToken(token: string): SessionPayload | null {
    if (!token || typeof token !== "string") return null;
    const parts = token.split(".");
    if (parts.length !== 2) return null;

    const [dataB64, providedSig] = parts;
    const expectedSig = sign(dataB64);
    if (!constantTimeEqual(providedSig, expectedSig)) {
      return null;
    }

    try {
      const payload = JSON.parse(
        Buffer.from(dataB64, "base64url").toString("utf8")
      ) as SessionPayload;
      if (!payload.sub || typeof payload.exp !== "number" || Date.now() > payload.exp) {
        return null;
      }
      return payload;
    } catch {
      return null;
    }
  }

  function setSessionCookie(res: Response, token: string): void {
    res.cookie(SESSION_COOKIE_NAME, token, {
      httpOnly: true,
      sameSite: "lax",
      secure: cookieSecure,
      path: "/",
      maxAge: SESSION_TTL_MS,
    });
  }

  function clearSessionCookie(res: Response): void {
    res.clearCookie(SESSION_COOKIE_NAME, {
      httpOnly: true,
      sameSite: "lax",
      secure: cookieSecure,
      path: "/",
    });
  }

  function requireAuth(req: Request, res: Response, next: NextFunction): void {
    const token = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
    const session = token ? verifySessionToken(token) : null;
    if (!session) {
      res.status(401).json({ error: "Authentication required" });
      return;
    }
    (req as Request & { adminUser?: string }).adminUser = session.sub;
    next();
  }

  return {
    verifyCredentials,
    createSessionToken,
    verifySessionToken,
    setSessionCookie,
    clearSessionCookie,
    requireAuth,
  };
}
