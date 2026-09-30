import { ToolDefinition, ToolExecutionContext } from "@/lib/agent/types";
import { getToolRegistry } from "@/lib/agent/tools/registry";
import { logger } from "@/lib/observability/logger";

export interface McpClientConfig {
  serverUrl: string;
  serverName?: string;
  authToken?: string;
  timeoutMs?: number;
}

export class McpClientAdapter {
  private serverUrl: string;
  private serverName: string;
  private authToken?: string;
  private timeoutMs: number;

  constructor(config: McpClientConfig) {
    this.serverUrl = config.serverUrl.replace(/\/+$/, "");
    this.serverName = config.serverName || "external-mcp";
    this.authToken = config.authToken;
    this.timeoutMs = config.timeoutMs || 10000;
  }

  async discoverAndRegisterTools(): Promise<string[]> {
    logger.info("Discovering tools from external MCP server", { serverUrl: this.serverUrl });

    const response = await this.rpcCall<{ tools: Array<{ name: string; description: string; inputSchema: Record<string, unknown> }> }>(
      "tools/list",
      {}
    );

    const registeredToolNames: string[] = [];
    const registry = getToolRegistry();

    for (const tool of response.tools) {
      const toolDef: ToolDefinition = {
        name: tool.name,
        description: tool.description,
        inputSchema: tool.inputSchema as ToolDefinition["inputSchema"],
        handler: async (_ctx: ToolExecutionContext, args: Record<string, unknown>) => {
          const callRes = await this.rpcCall<{ content: Array<{ type: string; text: string }> }>(
            "tools/call",
            {
              name: tool.name,
              arguments: args,
            }
          );
          return callRes.content;
        },
      };

      registry.register(toolDef);
      registeredToolNames.push(tool.name);
    }

    logger.info("Registered external MCP tools", { count: registeredToolNames.length, tools: registeredToolNames });
    return registeredToolNames;
  }

  private async rpcCall<T>(method: string, params: Record<string, unknown>): Promise<T> {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), this.timeoutMs);

    try {
      const headers: Record<string, string> = {
        "Content-Type": "application/json",
      };
      if (this.authToken) {
        headers["Authorization"] = `Bearer ${this.authToken}`;
      }

      const res = await fetch(this.serverUrl, {
        method: "POST",
        headers,
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: `req-${Date.now()}`,
          method,
          params,
        }),
        signal: controller.signal,
      });

      clearTimeout(timeout);

      if (!res.ok) {
        throw new Error(`MCP Server responded with HTTP status ${res.status}`);
      }

      const data = await res.json();
      if (data.error) {
        throw new Error(`MCP Error ${data.error.code}: ${data.error.message}`);
      }

      return data.result as T;
    } catch (err: unknown) {
      clearTimeout(timeout);
      throw err;
    }
  }
}
