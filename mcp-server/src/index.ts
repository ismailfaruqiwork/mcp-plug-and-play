import crypto from "node:crypto";
import express, { NextFunction, Request, Response } from "express";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { isInitializeRequest } from "@modelcontextprotocol/sdk/types.js";
import { DynamicAdapterManager, getMaskedConfig } from "@mcp-plug/shared";
import { createDatabaseMcpServer } from "./mcp-tools.js";

const PORT = Number.parseInt(process.env.MCP_PORT || process.env.PORT || "3001", 10);
const HOST = process.env.MCP_HOST || "0.0.0.0";
const MCP_AUTH_TOKEN = process.env.MCP_AUTH_TOKEN?.trim() || "";

const adapterManager = new DynamicAdapterManager();
const sessions = new Map<string, StreamableHTTPServerTransport>();

const app = express();
app.use(express.json({ limit: "1mb" }));

function requireBearerIfConfigured(req: Request, res: Response, next: NextFunction): void {
  if (!MCP_AUTH_TOKEN) {
    next();
    return;
  }
  const authHeader = req.headers.authorization || "";
  const expected = `Bearer ${MCP_AUTH_TOKEN}`;
  const a = Buffer.from(authHeader, "utf8");
  const b = Buffer.from(expected, "utf8");
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    res.status(401).json({
      jsonrpc: "2.0",
      error: { code: -32001, message: "Unauthorized: invalid or missing MCP bearer token" },
      id: null,
    });
    return;
  }
  next();
}

app.get("/health", (_req: Request, res: Response) => {
  try {
    const config = getMaskedConfig();
    res.json({
      status: "ok",
      service: "mcp-server",
      transport: "streamable-http",
      endpoint: "/mcp",
      activeSessions: sessions.size,
      config: {
        dbType: config.dbType,
        host: config.host,
        port: config.port,
        database: config.database,
        sslMode: config.sslMode,
        maxRows: config.maxRows,
        readOnly: config.readOnly,
        updatedAt: config.updatedAt,
        source: config.source,
      },
    });
  } catch (err) {
    res.status(500).json({
      status: "error",
      error: err instanceof Error ? err.message : String(err),
    });
  }
});

app.post("/mcp", requireBearerIfConfigured, async (req: Request, res: Response) => {
  try {
    const sessionId = req.headers["mcp-session-id"] as string | undefined;

    if (sessionId && sessions.has(sessionId)) {
      const transport = sessions.get(sessionId)!;
      await transport.handleRequest(req, res, req.body);
      return;
    }

    if (!sessionId && isInitializeRequest(req.body)) {
      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: () => crypto.randomUUID(),
        onsessioninitialized: (newSessionId) => {
          sessions.set(newSessionId, transport);
        },
      });

      transport.onclose = () => {
        if (transport.sessionId) {
          sessions.delete(transport.sessionId);
        }
      };

      const mcpServer = createDatabaseMcpServer(adapterManager);
      await mcpServer.connect(transport);
      await transport.handleRequest(req, res, req.body);
      return;
    }

    if (sessionId && !sessions.has(sessionId)) {
      res.status(404).json({
        jsonrpc: "2.0",
        error: { code: -32001, message: "Session not found or expired. Please re-initialize." },
        id: null,
      });
      return;
    }

    res.status(400).json({
      jsonrpc: "2.0",
      error: { code: -32000, message: "Bad Request: missing Mcp-Session-Id or initialize request." },
      id: null,
    });
  } catch (err) {
    console.error("[mcp-server] POST /mcp error:", err);
    if (!res.headersSent) {
      res.status(500).json({
        jsonrpc: "2.0",
        error: { code: -32603, message: "Internal MCP server error" },
        id: null,
      });
    }
  }
});

app.get("/mcp", requireBearerIfConfigured, async (req: Request, res: Response) => {
  const sessionId = req.headers["mcp-session-id"] as string | undefined;
  if (!sessionId || !sessions.has(sessionId)) {
    res.status(400).send("Invalid or missing Mcp-Session-Id header.");
    return;
  }
  const transport = sessions.get(sessionId)!;
  await transport.handleRequest(req, res);
});

app.delete("/mcp", requireBearerIfConfigured, async (req: Request, res: Response) => {
  const sessionId = req.headers["mcp-session-id"] as string | undefined;
  if (!sessionId || !sessions.has(sessionId)) {
    res.status(404).send("Session not found.");
    return;
  }
  const transport = sessions.get(sessionId)!;
  await transport.handleRequest(req, res);
});

const httpServer = app.listen(PORT, HOST, () => {
  console.log(`[mcp-server] Streamable HTTP listening on http://${HOST}:${PORT}/mcp`);
});

async function shutdown(): Promise<void> {
  console.log("[mcp-server] Shutting down...");
  for (const transport of sessions.values()) {
    await transport.close().catch(() => {});
  }
  sessions.clear();
  await adapterManager.close();
  httpServer.close(() => process.exit(0));
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
