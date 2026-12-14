import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

export function getInternalMcpUrl(): string {
  return process.env.MCP_SERVER_INTERNAL_URL?.trim() || "http://mcp-server:3001/mcp";
}

export function getInternalMcpHealthUrl(): string {
  const mcpUrl = getInternalMcpUrl();
  const parsed = new URL(mcpUrl);
  parsed.pathname = "/health";
  parsed.search = "";
  return parsed.toString();
}

function getMcpHeaders(): Record<string, string> {
  const token = process.env.MCP_AUTH_TOKEN?.trim();
  return token ? { Authorization: `Bearer ${token}` } : {};
}

export async function withMcpClient<T>(fn: (client: Client) => Promise<T>): Promise<T> {
  const client = new Client(
    { name: "config-portal-runner", version: "1.0.0" },
    { capabilities: {} }
  );

  const headers = getMcpHeaders();
  const transport = new StreamableHTTPClientTransport(new URL(getInternalMcpUrl()), {
    requestInit: Object.keys(headers).length > 0 ? { headers } : undefined,
  });

  await client.connect(transport);
  try {
    return await fn(client);
  } finally {
    await client.close().catch(() => {});
  }
}

export async function fetchMcpStatus(): Promise<{
  reachable: boolean;
  health?: unknown;
  tools?: Array<{ name: string; description?: string; inputSchema?: unknown }>;
  error?: string;
}> {
  try {
    const healthRes = await fetch(getInternalMcpHealthUrl(), {
      signal: AbortSignal.timeout(4000),
    });
    if (!healthRes.ok) {
      return {
        reachable: false,
        error: `MCP server health returned HTTP ${healthRes.status}`,
      };
    }
    const health = await healthRes.json();

    const toolsResult = await withMcpClient(async (client) => {
      return client.listTools();
    });

    return {
      reachable: true,
      health,
      tools: toolsResult.tools.map((t) => ({
        name: t.name,
        description: t.description,
        inputSchema: t.inputSchema,
      })),
    };
  } catch (err) {
    return {
      reachable: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function callMcpTool(
  name: string,
  args: Record<string, unknown>
): Promise<unknown> {
  return withMcpClient(async (client) => {
    return client.callTool({ name, arguments: args });
  });
}
