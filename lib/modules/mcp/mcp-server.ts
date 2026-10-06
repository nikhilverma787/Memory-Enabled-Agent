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

const SUPPORTED_PROTOCOL_VERSIONS = ["2025-03-26", "2024-11-05"] as const;

export class McpServer {
  private registry = getToolRegistry();
  private executor = getToolExecutor();

  /**
   * Handles a single JSON-RPC 2.0 / MCP request.
   * Returns `null` for JSON-RPC notifications (no `id` or `notifications/*`), which must never receive a response body.
   */
  async handleRequest(
    userId: string,
    req: JsonRpcRequest,
    contextInfo: { sessionId?: string; clientTurnId?: string } = {}
  ): Promise<JsonRpcResponse | null> {
    const isNotification =
      req?.id === undefined ||
      (typeof req?.method === "string" && req.method.startsWith("notifications/"));

    if (!req || req.jsonrpc !== "2.0" || typeof req.method !== "string" || !req.method) {
      if (isNotification) return null;
      return {
        jsonrpc: "2.0",
        id: req?.id ?? null,
        error: { code: -32600, message: "Invalid JSON-RPC 2.0 Request" },
      };
    }

    // Notifications (e.g. notifications/initialized, notifications/cancelled) must not be answered
    if (isNotification) {
      logger.debug("Received MCP notification", { method: req.method, userId });
      return null;
    }

    const rpcId = req.id ?? null;

    logger.info("Handling MCP JSON-RPC method", {
      method: req.method,
      userId,
      rpcId: String(rpcId),
    });

    switch (req.method) {
      case "ping":
        return {
          jsonrpc: "2.0",
          id: rpcId,
          result: {},
        };

      case "initialize": {
        const requestedVersion =
          typeof req.params?.protocolVersion === "string"
            ? req.params.protocolVersion
            : "2025-03-26";
        const negotiatedVersion = SUPPORTED_PROTOCOL_VERSIONS.includes(
          requestedVersion as (typeof SUPPORTED_PROTOCOL_VERSIONS)[number]
        )
          ? requestedVersion
          : "2025-03-26";

        return {
          jsonrpc: "2.0",
          id: rpcId,
          result: {
            protocolVersion: negotiatedVersion,
            serverInfo: {
              name: "conversation-ai-mcp",
              version: "1.1.0",
            },
            capabilities: {
              tools: {
                listChanged: false,
              },
            },
          },
        };
      }

      case "tools/list": {
        const tools = this.registry.listTools();
        return {
          jsonrpc: "2.0",
          id: rpcId,
          result: {
            tools,
          },
        };
      }

      case "tools/call": {
        const toolName = typeof req.params?.name === "string" ? req.params.name.trim() : "";
        const args = (
          req.params?.arguments && typeof req.params.arguments === "object"
            ? req.params.arguments
            : {}
        ) as Record<string, unknown>;

        if (!toolName) {
          return {
            jsonrpc: "2.0",
            id: rpcId,
            error: { code: -32602, message: "Missing tool name in params" },
          };
        }

        if (!this.registry.has(toolName)) {
          return {
            jsonrpc: "2.0",
            id: rpcId,
            error: { code: -32602, message: `Unknown tool: ${toolName}` },
          };
        }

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

        // Per MCP spec, tool execution errors/rejections/timeouts belong in result.isError = true
        if (executionResult.status !== "success") {
          const errorPayload = {
            status: executionResult.status,
            error: executionResult.error || "Tool execution failed",
            ...(executionResult.result && typeof executionResult.result === "object"
              ? (executionResult.result as Record<string, unknown>)
              : {}),
          };

          return {
            jsonrpc: "2.0",
            id: rpcId,
            result: {
              isError: true,
              content: [
                {
                  type: "text",
                  text: JSON.stringify(errorPayload, null, 2),
                },
              ],
            },
          };
        }

        return {
          jsonrpc: "2.0",
          id: rpcId,
          result: {
            isError: false,
            content: [
              {
                type: "text",
                text: JSON.stringify(executionResult.result, null, 2),
              },
            ],
          },
        };
      }

      default:
        return {
          jsonrpc: "2.0",
          id: rpcId,
          error: { code: -32601, message: `Method not found: ${req.method}` },
        };
    }
  }

  async handleBatch(
    userId: string,
    requests: JsonRpcRequest[],
    contextInfo: { sessionId?: string; clientTurnId?: string } = {}
  ): Promise<JsonRpcResponse[]> {
    const responses: JsonRpcResponse[] = [];
    for (const item of requests) {
      const res = await this.handleRequest(userId, item, contextInfo);
      if (res !== null) {
        responses.push(res);
      }
    }
    return responses;
  }
}

export const mcpServer = new McpServer();
