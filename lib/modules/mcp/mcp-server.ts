import crypto from "crypto";
import { Server as SdkMcpServer } from "@modelcontextprotocol/sdk/server/index.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import {
  CallToolRequestSchema,
  ErrorCode,
  ListToolsRequestSchema,
  McpError,
} from "@modelcontextprotocol/sdk/types.js";
import { getToolRegistry } from "@/lib/agent/tools/registry";
import { getToolExecutor } from "@/lib/agent/tools/executor";
import { logger } from "@/lib/observability/logger";

export interface JsonRpcRequest {
  jsonrpc: "2.0";
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

export interface JsonRpcResponse {
  jsonrpc: "2.0";
  id: string | number | null;
  result?: unknown;
  error?: {
    code: number;
    message: string;
    data?: unknown;
  };
}

function normalizeJsonRpcMessage(item: unknown): unknown {
  if (!item || typeof item !== "object" || Array.isArray(item)) {
    return item;
  }
  const msg = { ...(item as Record<string, unknown>) };
  if (msg.method === "initialize") {
    const rawParams =
      msg.params && typeof msg.params === "object"
        ? { ...(msg.params as Record<string, unknown>) }
        : {};
    if (!rawParams.protocolVersion) rawParams.protocolVersion = "2025-03-26";
    if (!rawParams.capabilities) rawParams.capabilities = {};
    if (!rawParams.clientInfo) {
      rawParams.clientInfo = { name: "http-client", version: "1.0.0" };
    }
    msg.params = rawParams;
  }
  return msg;
}

function createSdkTransportRequest(req: Request): Request {
  const headers = new Headers(req.headers);
  const accept = headers.get("accept") || "";
  if (!accept.includes("application/json") || !accept.includes("text/event-stream")) {
    headers.set("accept", "application/json, text/event-stream");
  }
  if (req.method === "POST" && !headers.get("content-type")) {
    headers.set("content-type", "application/json");
  }
  return new Request(req.url, {
    method: req.method,
    headers,
  });
}

export class McpServer {
  private registry = getToolRegistry();
  private executor = getToolExecutor();

  private createSdkServer(
    userId: string,
    contextInfo: { sessionId?: string; clientTurnId?: string } = {}
  ): SdkMcpServer {
    const server = new SdkMcpServer(
      {
        name: "conversation-ai-mcp",
        version: "1.1.0",
      },
      {
        capabilities: {
          tools: {
            listChanged: false,
          },
        },
      }
    );

    server.setRequestHandler(ListToolsRequestSchema, async () => {
      const tools = this.registry.listTools().map((tool) => ({
        name: tool.name,
        description: tool.description,
        inputSchema: {
          type: "object" as const,
          properties: tool.inputSchema.properties || {},
          required: tool.inputSchema.required || [],
        },
        ...(tool.annotations ? { annotations: tool.annotations } : {}),
      }));

      return { tools };
    });

    server.setRequestHandler(CallToolRequestSchema, async (request) => {
      const toolName = String(request.params.name || "").trim();
      const args = (request.params.arguments || {}) as Record<string, unknown>;

      if (!toolName) {
        throw new McpError(ErrorCode.InvalidParams, "Missing tool name in params");
      }

      if (!this.registry.has(toolName)) {
        throw new McpError(ErrorCode.InvalidParams, `Unknown tool: ${toolName}`);
      }

      logger.info("Executing MCP SDK tools/call", {
        toolName,
        userId,
      });

      const executionResult = await this.executor.executeTool(
        toolName,
        args,
        {
          userId,
          sessionId: contextInfo.sessionId,
          clientTurnId: contextInfo.clientTurnId,
        },
        15000
      );

      // Per MCP spec, tool execution failures/rejections return result.isError = true
      if (executionResult.status !== "success") {
        const errorPayload = {
          status: executionResult.status,
          error: executionResult.error || "Tool execution failed",
          ...(executionResult.result && typeof executionResult.result === "object"
            ? (executionResult.result as Record<string, unknown>)
            : {}),
        };

        return {
          isError: true,
          content: [
            {
              type: "text" as const,
              text: JSON.stringify(errorPayload, null, 2),
            },
          ],
        };
      }

      return {
        isError: false,
        content: [
          {
            type: "text" as const,
            text: JSON.stringify(executionResult.result, null, 2),
          },
        ],
      };
    });

    return server;
  }

  /**
   * Handles a Web Standard HTTP request via the official @modelcontextprotocol/sdk
   * Server and WebStandardStreamableHTTPServerTransport.
   */
  async handleHttpRequest(
    userId: string,
    req: Request,
    parsedBody?: unknown,
    contextInfo: { sessionId?: string; clientTurnId?: string } = {}
  ): Promise<Response> {
    const sdkServer = this.createSdkServer(userId, contextInfo);
    const transport = new WebStandardStreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });

    await sdkServer.connect(transport);

    const normalizedBody = Array.isArray(parsedBody)
      ? parsedBody.map(normalizeJsonRpcMessage)
      : parsedBody !== undefined
        ? normalizeJsonRpcMessage(parsedBody)
        : undefined;

    try {
      const normalizedReq = createSdkTransportRequest(req);
      const response = await transport.handleRequest(
        normalizedReq,
        normalizedBody !== undefined ? { parsedBody: normalizedBody } : undefined
      );

      const headers = new Headers(response.headers);
      const existingSessionId = req.headers.get("mcp-session-id");
      const isInit =
        normalizedBody &&
        typeof normalizedBody === "object" &&
        !Array.isArray(normalizedBody) &&
        (normalizedBody as { method?: string }).method === "initialize";

      if (isInit && response.status === 200) {
        headers.set("Mcp-Session-Id", existingSessionId || crypto.randomUUID());
      } else if (existingSessionId && !headers.has("mcp-session-id")) {
        headers.set("Mcp-Session-Id", existingSessionId);
      }

      return new Response(response.body, {
        status: response.status,
        statusText: response.statusText,
        headers,
      });
    } finally {
      await sdkServer.close().catch(() => {});
    }
  }

  /**
   * Executes a single JSON-RPC 2.0 request through the official MCP SDK server.
   * Returns `null` for notifications (HTTP 202 Accepted).
   */
  async handleRequest(
    userId: string,
    req: JsonRpcRequest,
    contextInfo: { sessionId?: string; clientTurnId?: string } = {}
  ): Promise<JsonRpcResponse | null> {
    const syntheticReq = new Request("http://localhost/api/v1/mcp", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
    });
    const res = await this.handleHttpRequest(userId, syntheticReq, req, contextInfo);
    if (res.status === 202 || res.status === 204) {
      return null;
    }
    return (await res.json()) as JsonRpcResponse;
  }

  async handleBatch(
    userId: string,
    requests: JsonRpcRequest[],
    contextInfo: { sessionId?: string; clientTurnId?: string } = {}
  ): Promise<JsonRpcResponse[]> {
    const syntheticReq = new Request("http://localhost/api/v1/mcp", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
    });
    const res = await this.handleHttpRequest(userId, syntheticReq, requests, contextInfo);
    if (res.status === 202 || res.status === 204) {
      return [];
    }
    const parsed = await res.json();
    return Array.isArray(parsed) ? (parsed as JsonRpcResponse[]) : [parsed as JsonRpcResponse];
  }
}

export const mcpServer = new McpServer();
