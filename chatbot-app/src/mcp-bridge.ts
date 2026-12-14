import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

export interface McpToolDefinition {
  name: string;
  description?: string;
  inputSchema: Record<string, unknown>;
}

export interface OpenAIToolDefinition {
  type: "function";
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
}

export function getMcpEndpointUrl(): string {
  return process.env.MCP_SERVER_INTERNAL_URL?.trim() || "http://mcp-server:3001/mcp";
}

function getAuthHeaders(): Record<string, string> {
  const token = process.env.MCP_AUTH_TOKEN?.trim();
  return token ? { Authorization: `Bearer ${token}` } : {};
}

export async function withChatbotMcpClient<T>(
  fn: (client: Client) => Promise<T>,
  endpointUrl = getMcpEndpointUrl()
): Promise<T> {
  const client = new Client(
    { name: "database-chatbot-client", version: "1.0.0" },
    { capabilities: {} }
  );

  const headers = getAuthHeaders();
  const transport = new StreamableHTTPClientTransport(new URL(endpointUrl), {
    requestInit: Object.keys(headers).length > 0 ? { headers } : undefined,
  });

  await client.connect(transport);
  try {
    return await fn(client);
  } finally {
    await client.close().catch(() => {});
  }
}

export async function fetchMcpTools(endpointUrl = getMcpEndpointUrl()): Promise<McpToolDefinition[]> {
  return withChatbotMcpClient(async (client) => {
    const res = await client.listTools();
    return res.tools.map((t) => ({
      name: t.name,
      description: t.description,
      inputSchema: (t.inputSchema as Record<string, unknown>) ?? {
        type: "object",
        properties: {},
      },
    }));
  }, endpointUrl);
}

export function toOpenAiTools(mcpTools: McpToolDefinition[]): OpenAIToolDefinition[] {
  return mcpTools.map((tool) => ({
    type: "function",
    function: {
      name: tool.name,
      description: tool.description || `Invoke MCP tool ${tool.name}`,
      parameters: tool.inputSchema || { type: "object", properties: {} },
    },
  }));
}

export function extractMcpResultText(result: unknown): { text: string; isError: boolean } {
  const typed = result as {
    isError?: boolean;
    content?: Array<{ type?: string; text?: string }>;
  };
  const parts = (typed?.content ?? [])
    .filter((c) => c.type === "text" && typeof c.text === "string")
    .map((c) => c.text as string);

  return {
    text: parts.join("\n") || JSON.stringify(result),
    isError: Boolean(typed?.isError),
  };
}
