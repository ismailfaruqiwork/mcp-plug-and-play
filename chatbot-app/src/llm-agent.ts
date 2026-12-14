import {
  extractMcpResultText,
  getMcpEndpointUrl,
  toOpenAiTools,
  withChatbotMcpClient,
} from "./mcp-bridge.js";

export interface ChatMessageInput {
  role: "user" | "assistant";
  content: string;
}

export interface ToolExecutionTrace {
  name: string;
  arguments: Record<string, unknown>;
  durationMs: number;
  isError: boolean;
  output: string;
}

interface LlmMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string | null;
  tool_call_id?: string;
  name?: string;
  tool_calls?: Array<{
    id: string;
    type: "function";
    function: {
      name: string;
      arguments: string;
    };
  }>;
}

interface LlmCompletionResponse {
  choices?: Array<{
    finish_reason?: string;
    message?: {
      role?: string;
      content?: string | null;
      tool_calls?: Array<{
        id: string;
        type: "function";
        function: {
          name: string;
          arguments: string;
        };
      }>;
    };
  }>;
  error?: { message?: string };
}

export interface LlmConfig {
  baseUrl: string;
  apiKey: string;
  model: string;
  temperature: number;
  maxToolRounds: number;
}

export function getLlmConfig(): LlmConfig {
  const baseUrl = (process.env.LLM_BASE_URL?.trim() || "https://api.openai.com/v1").replace(
    /\/+$/,
    ""
  );
  const apiKey = process.env.LLM_API_KEY?.trim() || "";
  const model = process.env.LLM_MODEL?.trim() || "gpt-4o-mini";
  const temperature = Number.parseFloat(process.env.LLM_TEMPERATURE || "0.1");
  const maxToolRounds = Number.parseInt(process.env.LLM_MAX_TOOL_ROUNDS || "8", 10);

  return {
    baseUrl,
    apiKey,
    model,
    temperature: Number.isFinite(temperature) ? temperature : 0.1,
    maxToolRounds: Number.isFinite(maxToolRounds) && maxToolRounds > 0 ? maxToolRounds : 8,
  };
}

function isLocalLlmEndpoint(baseUrl: string): boolean {
  try {
    const host = new URL(baseUrl).hostname.toLowerCase();
    return (
      host === "localhost" ||
      host === "127.0.0.1" ||
      host === "host.docker.internal" ||
      host === "ollama"
    );
  } catch {
    return false;
  }
}

const SYSTEM_PROMPT = `You are a helpful, accurate SQL database assistant connected to a live read-only database via MCP tools.

Follow these rules strictly:
1. Never guess table names or column names. Always call \`list_tables\` first if you do not already know the schema, and call \`describe_table\` before writing queries on unfamiliar tables.
2. Only run read-only SQL queries via \`run_readonly_query\` (SELECT, WITH, or EXPLAIN). Never attempt INSERT, UPDATE, DELETE, DROP, or DDL statements.
3. Base your answer strictly on the tool results returned. If a query returns zero rows or an error, state that clearly and transparently.
4. When presenting tabular data, summarize key findings clearly and format small tables cleanly in markdown.`;

export async function runChatbotTurn(
  userMessages: ChatMessageInput[],
  mcpEndpoint = getMcpEndpointUrl()
): Promise<{
  reply: string;
  toolCalls: ToolExecutionTrace[];
  model: string;
}> {
  const llm = getLlmConfig();

  if (!llm.apiKey && !isLocalLlmEndpoint(llm.baseUrl)) {
    throw new Error(
      "LLM_API_KEY is not configured. Set LLM_API_KEY in .env (or point LLM_BASE_URL to a local Ollama endpoint such as http://host.docker.internal:11434/v1)."
    );
  }

  const toolCallsTrace: ToolExecutionTrace[] = [];

  return withChatbotMcpClient(async (mcpClient) => {
    const listed = await mcpClient.listTools();
    const openAiTools = toOpenAiTools(
      listed.tools.map((t) => ({
        name: t.name,
        description: t.description,
        inputSchema: (t.inputSchema as Record<string, unknown>) ?? {
          type: "object",
          properties: {},
        },
      }))
    );

    const messages: LlmMessage[] = [
      { role: "system", content: SYSTEM_PROMPT },
      ...userMessages.map((m) => ({ role: m.role, content: m.content })),
    ];

    for (let round = 0; round < llm.maxToolRounds; round++) {
      const headers: Record<string, string> = {
        "Content-Type": "application/json",
      };
      if (llm.apiKey) {
        headers.Authorization = `Bearer ${llm.apiKey}`;
      }
      if (llm.baseUrl.includes("openrouter.ai")) {
        headers["HTTP-Referer"] = "http://localhost:3002";
        headers["X-Title"] = "Database MCP Chatbot";
      }

      const response = await fetch(`${llm.baseUrl}/chat/completions`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          model: llm.model,
          temperature: llm.temperature,
          messages,
          tools: openAiTools.length > 0 ? openAiTools : undefined,
          tool_choice: openAiTools.length > 0 ? "auto" : undefined,
        }),
        signal: AbortSignal.timeout(60_000),
      });

      const body = (await response.json().catch(() => ({}))) as LlmCompletionResponse;
      if (!response.ok) {
        const msg = body?.error?.message || `LLM provider returned HTTP ${response.status}`;
        throw new Error(msg);
      }

      const choice = body.choices?.[0];
      const assistantMsg = choice?.message;
      if (!assistantMsg) {
        throw new Error("LLM provider returned an empty response.");
      }

      const pendingToolCalls = assistantMsg.tool_calls ?? [];
      if (pendingToolCalls.length === 0) {
        return {
          reply: assistantMsg.content?.trim() || "No response generated.",
          toolCalls: toolCallsTrace,
          model: llm.model,
        };
      }

      messages.push({
        role: "assistant",
        content: assistantMsg.content ?? null,
        tool_calls: pendingToolCalls,
      });

      for (const tc of pendingToolCalls) {
        const toolName = tc.function?.name;
        let parsedArgs: Record<string, unknown> = {};
        try {
          parsedArgs = tc.function?.arguments ? JSON.parse(tc.function.arguments) : {};
        } catch {
          parsedArgs = {};
        }

        const start = Date.now();
        let output = "";
        let isError = false;

        try {
          const mcpRes = await mcpClient.callTool({
            name: toolName,
            arguments: parsedArgs,
          });
          const extracted = extractMcpResultText(mcpRes);
          output = extracted.text;
          isError = extracted.isError;
        } catch (err) {
          output = err instanceof Error ? err.message : String(err);
          isError = true;
        }

        const durationMs = Date.now() - start;
        toolCallsTrace.push({
          name: toolName,
          arguments: parsedArgs,
          durationMs,
          isError,
          output,
        });

        messages.push({
          role: "tool",
          tool_call_id: tc.id,
          name: toolName,
          content: output,
        });
      }
    }

    return {
      reply:
        "Reached maximum tool-calling rounds without a final answer. Try asking a more specific question.",
      toolCalls: toolCallsTrace,
      model: llm.model,
    };
  }, mcpEndpoint);
}
