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

export class McpServer {
  private registry = getToolRegistry();
  private executor = getToolExecutor();

  async handleRequest(
    userId: string,
    req: JsonRpcRequest,
    contextInfo: { sessionId?: string; clientTurnId?: string } = {}
  ): Promise<JsonRpcResponse> {
    const rpcId = req.id ?? null;

    if (req.jsonrpc !== "2.0" || !req.method) {
      return {
        jsonrpc: "2.0",
        id: rpcId,
        error: { code: -32600, message: "Invalid JSON-RPC 2.0 Request" },
      };
    }

    logger.info("Handling MCP JSON-RPC method", {
      method: req.method,
      userId,
      rpcId: String(rpcId),
    });

    switch (req.method) {
      case "initialize":
        return {
          jsonrpc: "2.0",
          id: rpcId,
          result: {
            protocolVersion: "2024-11-05",
            serverInfo: {
              name: "conversation-ai-mcp",
              version: "1.0.0",
            },
            capabilities: {
              tools: {},
            },
          },
        };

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
        const toolName = req.params?.name as string;
        const args = (req.params?.arguments || {}) as Record<string, unknown>;

        if (!toolName) {
          return {
            jsonrpc: "2.0",
            id: rpcId,
            error: { code: -32602, message: "Missing tool name in params" },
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

        if (executionResult.status === "rejected") {
          return {
            jsonrpc: "2.0",
            id: rpcId,
            error: {
              code: -32602,
              message: executionResult.error || "Tool call rejected due to invalid arguments or permissions",
            },
          };
        }

        if (executionResult.status === "timed_out") {
          return {
            jsonrpc: "2.0",
            id: rpcId,
            error: {
              code: -32000,
              message: `Tool execution timed out: ${executionResult.error}`,
            },
          };
        }

        if (executionResult.status === "failed") {
          return {
            jsonrpc: "2.0",
            id: rpcId,
            error: {
              code: -32603,
              message: executionResult.error || "Tool execution failed",
            },
          };
        }

        return {
          jsonrpc: "2.0",
          id: rpcId,
          result: {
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
}

export const mcpServer = new McpServer();
