import path from "node:path";
import { fileURLToPath } from "node:url";
import express, { Request, Response } from "express";
import { z } from "zod";
import { getLlmConfig, runChatbotTurn } from "./llm-agent.js";
import { fetchMcpTools, getMcpEndpointUrl } from "./mcp-bridge.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number.parseInt(process.env.CHATBOT_PORT || process.env.PORT || "3002", 10);
const HOST = process.env.CHATBOT_HOST || "0.0.0.0";

const app = express();
app.use(express.json({ limit: "1mb" }));

app.get("/health", (_req: Request, res: Response) => {
  res.json({ status: "ok", service: "chatbot-app" });
});

app.get("/api/status", async (_req: Request, res: Response) => {
  const llm = getLlmConfig();
  const mcpUrl = getMcpEndpointUrl();

  try {
    const tools = await fetchMcpTools(mcpUrl);
    res.json({
      mcpConnected: true,
      mcpUrl,
      tools,
      llm: {
        baseUrl: llm.baseUrl,
        model: llm.model,
        hasApiKey: llm.apiKey.length > 0,
      },
    });
  } catch (err) {
    res.json({
      mcpConnected: false,
      mcpUrl,
      tools: [],
      mcpError: err instanceof Error ? err.message : String(err),
      llm: {
        baseUrl: llm.baseUrl,
        model: llm.model,
        hasApiKey: llm.apiKey.length > 0,
      },
    });
  }
});

app.get("/api/tools", async (_req: Request, res: Response) => {
  try {
    const tools = await fetchMcpTools();
    res.json({ tools });
  } catch (err) {
    res.status(502).json({
      error: err instanceof Error ? err.message : "Failed to fetch MCP tools.",
    });
  }
});

const ChatRequestSchema = z.object({
  messages: z
    .array(
      z.object({
        role: z.enum(["user", "assistant"]),
        content: z.string().min(1).max(16000),
      })
    )
    .min(1)
    .max(50),
});

app.post("/api/chat", async (req: Request, res: Response) => {
  const parsed = ChatRequestSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({
      error: "Request must include a non-empty messages array.",
    });
    return;
  }

  try {
    const result = await runChatbotTurn(parsed.data.messages);
    res.json(result);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error("[chatbot-app] /api/chat error:", message);
    res.status(500).json({ error: message });
  }
});

const publicDir = path.resolve(__dirname, "../public");
app.use(express.static(publicDir));
app.get("*", (_req: Request, res: Response) => {
  res.sendFile(path.join(publicDir, "index.html"));
});

app.listen(PORT, HOST, () => {
  console.log(`[chatbot-app] Browser chatbot running at http://${HOST}:${PORT}`);
});
