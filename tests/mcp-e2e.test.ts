import { describe, it } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import http from "node:http";
import express from "express";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { isInitializeRequest } from "@modelcontextprotocol/sdk/types.js";
import {
  type DatabaseAdapter,
  DynamicAdapterManager,
  registerDatabaseAdapter,
  validateReadOnlyQuery,
} from "@mcp-plug/shared";
import { createDatabaseMcpServer } from "../mcp-server/dist/mcp-tools.js";
import { runChatbotTurn } from "../chatbot-app/dist/llm-agent.js";

class InMemorySqlAdapter implements DatabaseAdapter {
  readonly dbType = "mockdb";

  async testConnection() {
    return {
      ok: true,
      dbType: "postgres" as const,
      latencyMs: 1,
      serverVersion: "MockDB 1.0",
      message: "OK",
    };
  }

  async listTables() {
    return [{ schema: "public", name: "customers", type: "BASE TABLE" }];
  }

  async describeTable(tableName: string) {
    if (tableName !== "customers") {
      throw new Error(`Unknown table ${tableName}`);
    }
    return [
      {
        name: "id",
        data_type: "integer",
        is_nullable: false,
        column_default: null,
        is_primary_key: true,
      },
      {
        name: "name",
        data_type: "text",
        is_nullable: false,
        column_default: null,
        is_primary_key: false,
      },
    ];
  }

  async runReadOnlyQuery(sql: string, limit: number) {
    const check = validateReadOnlyQuery(sql);
    if (!check.valid) throw new Error(check.error);
    const allRows = [
      { id: 1, name: "Acme Corp" },
      { id: 2, name: "Globex" },
    ];
    const rows = allRows.slice(0, limit);
    return {
      columns: ["id", "name"],
      row_count: rows.length,
      rows,
      limit_applied: limit,
      truncated: false,
    };
  }

  async close() {}
}

describe("end-to-end Streamable HTTP MCP and Chatbot loop", () => {
  it("lists tools, executes read-only tools, blocks mutations, and completes LLM tool-calling turn", async () => {
    registerDatabaseAdapter("postgres", () => new InMemorySqlAdapter());
    process.env.DB_TYPE = "postgres";

    const adapterManager = new DynamicAdapterManager();
    const sessions = new Map<string, StreamableHTTPServerTransport>();
    const mcpApp = express();
    mcpApp.use(express.json());

    mcpApp.post("/mcp", async (req, res) => {
      const sid = req.headers["mcp-session-id"] as string | undefined;
      if (sid && sessions.has(sid)) {
        await sessions.get(sid)!.handleRequest(req, res, req.body);
        return;
      }
      if (!sid && isInitializeRequest(req.body)) {
        const transport = new StreamableHTTPServerTransport({
          sessionIdGenerator: () => crypto.randomUUID(),
          onsessioninitialized: (id) => sessions.set(id, transport),
        });
        transport.onclose = () => {
          if (transport.sessionId) sessions.delete(transport.sessionId);
        };
        const srv = createDatabaseMcpServer(adapterManager);
        await srv.connect(transport);
        await transport.handleRequest(req, res, req.body);
        return;
      }
      res.status(400).end();
    });

    const mcpHttpServer = await new Promise<http.Server>((resolve) => {
      const s = mcpApp.listen(0, "127.0.0.1", () => resolve(s));
    });
    const mcpPort = (mcpHttpServer.address() as { port: number }).port;
    const mcpUrl = `http://127.0.0.1:${mcpPort}/mcp`;

    // Mock OpenAI-compatible LLM server that calls list_tables -> run_readonly_query -> answers
    let llmStep = 0;
    const llmApp = express();
    llmApp.use(express.json());
    llmApp.post("/v1/chat/completions", (_req, res) => {
      llmStep += 1;
      if (llmStep === 1) {
        res.json({
          choices: [
            {
              finish_reason: "tool_calls",
              message: {
                role: "assistant",
                content: null,
                tool_calls: [
                  {
                    id: "call_1",
                    type: "function",
                    function: { name: "list_tables", arguments: "{}" },
                  },
                ],
              },
            },
          ],
        });
        return;
      }
      if (llmStep === 2) {
        res.json({
          choices: [
            {
              finish_reason: "tool_calls",
              message: {
                role: "assistant",
                content: null,
                tool_calls: [
                  {
                    id: "call_2",
                    type: "function",
                    function: {
                      name: "run_readonly_query",
                      arguments: JSON.stringify({
                        sql: "SELECT id, name FROM customers",
                        limit: 10,
                      }),
                    },
                  },
                ],
              },
            },
          ],
        });
        return;
      }
      res.json({
        choices: [
          {
            finish_reason: "stop",
            message: {
              role: "assistant",
              content: "There are 2 customers: Acme Corp and Globex.",
            },
          },
        ],
      });
    });

    const llmHttpServer = await new Promise<http.Server>((resolve) => {
      const s = llmApp.listen(0, "127.0.0.1", () => resolve(s));
    });
    const llmPort = (llmHttpServer.address() as { port: number }).port;

    try {
      // 1. Direct MCP client verification over Streamable HTTP
      const client = new Client({ name: "e2e-test", version: "1.0.0" }, { capabilities: {} });
      await client.connect(new StreamableHTTPClientTransport(new URL(mcpUrl)));

      const tools = await client.listTools();
      const toolNames = tools.tools.map((t) => t.name).sort();
      assert.deepEqual(toolNames, ["describe_table", "list_tables", "run_readonly_query"]);

      const blocked = await client.callTool({
        name: "run_readonly_query",
        arguments: { sql: "DROP TABLE customers" },
      });
      assert.equal((blocked as { isError?: boolean }).isError, true);

      await client.close();

      // 2. Full Chatbot LLM + MCP Streamable HTTP loop
      process.env.LLM_BASE_URL = `http://127.0.0.1:${llmPort}/v1`;
      process.env.LLM_API_KEY = "test-key";
      process.env.LLM_MODEL = "mock-gpt";

      const chatResult = await runChatbotTurn(
        [{ role: "user", content: "Who are the customers?" }],
        mcpUrl
      );

      assert.equal(chatResult.reply, "There are 2 customers: Acme Corp and Globex.");
      assert.equal(chatResult.toolCalls.length, 2);
      assert.equal(chatResult.toolCalls[0].name, "list_tables");
      assert.equal(chatResult.toolCalls[1].name, "run_readonly_query");
      assert.equal(chatResult.toolCalls[1].isError, false);
    } finally {
      for (const t of sessions.values()) {
        await t.close().catch(() => {});
      }
      await adapterManager.close();
      await new Promise<void>((resolve) => mcpHttpServer.close(() => resolve()));
      await new Promise<void>((resolve) => llmHttpServer.close(() => resolve()));
    }
  });
});
