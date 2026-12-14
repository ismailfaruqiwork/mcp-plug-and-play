import path from "node:path";
import { fileURLToPath } from "node:url";
import cookieParser from "cookie-parser";
import express, { Request, Response } from "express";
import { z } from "zod";
import {
  ConfigUpdateInputSchema,
  PASSWORD_MASK,
  ResolvedConfig,
  getMaskedConfig,
  loadActiveConfig,
  saveConfig,
  testDatabaseConnection,
} from "@mcp-plug/shared";
import { SESSION_COOKIE_NAME, createAuthManager } from "./auth.js";
import {
  callMcpTool,
  fetchMcpStatus,
  getInternalMcpUrl,
} from "./mcp-client.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number.parseInt(process.env.CONFIG_PORTAL_PORT || process.env.PORT || "3000", 10);
const HOST = process.env.CONFIG_PORTAL_HOST || "0.0.0.0";

const auth = createAuthManager();
const app = express();

app.use(express.json({ limit: "1mb" }));
app.use(cookieParser());

// Simple in-memory login rate limiter (per IP)
const loginAttempts = new Map<string, { count: number; resetAt: number }>();
function checkLoginRateLimit(ip: string): boolean {
  const now = Date.now();
  const entry = loginAttempts.get(ip);
  if (!entry || now > entry.resetAt) {
    loginAttempts.set(ip, { count: 1, resetAt: now + 60_000 });
    return true;
  }
  if (entry.count >= 20) {
    return false;
  }
  entry.count += 1;
  return true;
}

app.get("/health", (_req: Request, res: Response) => {
  res.json({ status: "ok", service: "config-portal" });
});

// ---------------------------------------------------------------------------
// Authentication Routes
// ---------------------------------------------------------------------------
const LoginSchema = z.object({
  username: z.string().min(1),
  password: z.string().min(1),
});

app.post("/api/auth/login", async (req: Request, res: Response) => {
  const ip = req.ip || "unknown";
  if (!checkLoginRateLimit(ip)) {
    res.status(429).json({ error: "Too many login attempts. Please wait a minute." });
    return;
  }

  const parsed = LoginSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Username and password are required." });
    return;
  }

  const valid = await auth.verifyCredentials(parsed.data.username, parsed.data.password);
  if (!valid) {
    res.status(401).json({ error: "Invalid username or password." });
    return;
  }

  const token = auth.createSessionToken(parsed.data.username.trim());
  auth.setSessionCookie(res, token);
  res.json({ ok: true, username: parsed.data.username.trim() });
});

app.post("/api/auth/logout", (_req: Request, res: Response) => {
  auth.clearSessionCookie(res);
  res.json({ ok: true });
});

app.get("/api/auth/me", (req: Request, res: Response) => {
  const token = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
  const session = token ? auth.verifySessionToken(token) : null;
  if (!session) {
    res.status(401).json({ authenticated: false });
    return;
  }
  res.json({ authenticated: true, username: session.sub });
});

// ---------------------------------------------------------------------------
// Configuration Routes (Protected)
// ---------------------------------------------------------------------------
app.get("/api/config", auth.requireAuth, (_req: Request, res: Response) => {
  try {
    const masked = getMaskedConfig();
    res.json(masked);
  } catch (err) {
    res.status(500).json({
      error: err instanceof Error ? err.message : "Failed to load configuration.",
    });
  }
});

app.post("/api/config/test", auth.requireAuth, async (req: Request, res: Response) => {
  const parsed = ConfigUpdateInputSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({
      ok: false,
      error: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "),
    });
    return;
  }

  try {
    const input = parsed.data;
    let effectivePassword = input.password ?? "";
    if (!effectivePassword || effectivePassword === PASSWORD_MASK) {
      const current = loadActiveConfig();
      effectivePassword = current.password;
    }

    const testConfig: ResolvedConfig = {
      dbType: input.dbType,
      host: input.host,
      port: input.port,
      database: input.database,
      username: input.username,
      password: effectivePassword,
      sslMode: input.sslMode,
      connectTimeoutMs: input.connectTimeoutMs,
      mcpPublicUrl: input.mcpPublicUrl,
      maxRows: input.maxRows,
      readOnly: true,
      updatedAt: new Date().toISOString(),
      source: "file",
    };

    const result = await testDatabaseConnection(testConfig);
    res.status(result.ok ? 200 : 400).json(result);
  } catch (err) {
    res.status(500).json({
      ok: false,
      error: err instanceof Error ? err.message : "Failed to test connection.",
    });
  }
});

app.put("/api/config", auth.requireAuth, (req: Request, res: Response) => {
  const parsed = ConfigUpdateInputSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({
      error: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "),
    });
    return;
  }

  try {
    const saved = saveConfig(parsed.data);
    res.json({ ok: true, config: saved });
  } catch (err) {
    res.status(500).json({
      error: err instanceof Error ? err.message : "Failed to save configuration.",
    });
  }
});

// ---------------------------------------------------------------------------
// Connect MCP & Live Tool Runner Routes (Protected)
// ---------------------------------------------------------------------------
app.get("/api/mcp/status", auth.requireAuth, async (_req: Request, res: Response) => {
  try {
    const config = getMaskedConfig();
    const status = await fetchMcpStatus();
    res.json({
      ...status,
      mcpPublicUrl: config.mcpPublicUrl,
      mcpInternalUrl: getInternalMcpUrl(),
      activeConfig: config,
    });
  } catch (err) {
    res.status(500).json({
      reachable: false,
      error: err instanceof Error ? err.message : String(err),
    });
  }
});

const RunToolSchema = z.object({
  tool: z.enum(["list_tables", "describe_table", "run_readonly_query"]),
  arguments: z.record(z.unknown()).default({}),
});

app.post("/api/mcp/run-tool", auth.requireAuth, async (req: Request, res: Response) => {
  const parsed = RunToolSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid tool runner request." });
    return;
  }

  const start = Date.now();
  try {
    const result = await callMcpTool(parsed.data.tool, parsed.data.arguments);
    res.json({
      ok: true,
      durationMs: Date.now() - start,
      result,
    });
  } catch (err) {
    res.status(500).json({
      ok: false,
      durationMs: Date.now() - start,
      error: err instanceof Error ? err.message : String(err),
    });
  }
});

// Serve static Web UI
const publicDir = path.resolve(__dirname, "../public");
app.use(express.static(publicDir));
app.get("*", (_req: Request, res: Response) => {
  res.sendFile(path.join(publicDir, "index.html"));
});

app.listen(PORT, HOST, () => {
  console.log(`[config-portal] Admin webview running at http://${HOST}:${PORT}`);
});
