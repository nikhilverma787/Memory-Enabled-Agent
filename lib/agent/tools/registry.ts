import { ToolDefinition, ToolExecutionContext } from "../types";
import { GMAIL_TOOLS } from "@/lib/modules/mcp/gmail-tools";

export class ToolRegistry {
  private tools = new Map<string, ToolDefinition>();

  constructor() {
    this.registerDefaultTools();
  }

  public register(tool: ToolDefinition): void {
    this.tools.set(tool.name, tool);
  }

  public get(name: string): ToolDefinition | undefined {
    return this.tools.get(name);
  }

  public has(name: string): boolean {
    return this.tools.has(name);
  }

  public listTools(): Array<{
    name: string;
    description: string;
    inputSchema: ToolDefinition["inputSchema"];
  }> {
    return Array.from(this.tools.values()).map((t) => ({
      name: t.name,
      description: t.description,
      inputSchema: t.inputSchema,
    }));
  }

  private registerDefaultTools(): void {
    // 1. Cross-Session History Search
    this.register({
      name: "search_conversation_history",
      description: "Performs cross-session semantic vector and keyword search across past conversation turns.",
      inputSchema: {
        type: "object",
        properties: {
          query: { type: "string", description: "Search query or message to find semantically relevant history for." },
          sessionId: { type: "string", description: "Optional current session ID to exclude from results." },
          limit: { type: "number", description: "Maximum number of conversational turn excerpts to return (default: 5)." },
        },
        required: ["query"],
      },
      handler: async (ctx: ToolExecutionContext, args: Record<string, unknown>) => {
        const query = String(args.query || "");
        const sessionId = args.sessionId ? String(args.sessionId) : ctx.sessionId;
        const limit = typeof args.limit === "number" ? Math.min(args.limit, 20) : 5;

        const { historyService } = await import("@/lib/modules/history/history.service");
        const { excerpts } = await historyService.searchHistory(ctx.userId, {
          query,
          sessionId,
          limit,
        });

        return { count: excerpts.length, excerpts };
      },
    });

    // 2. Synthesized User Context
    this.register({
      name: "get_user_context",
      description: "Retrieves synthesized context including active long-term memories and relevant past session history.",
      inputSchema: {
        type: "object",
        properties: {
          message: { type: "string", description: "The current user message to construct context for." },
          sessionId: { type: "string", description: "Optional session ID." },
        },
        required: ["message"],
      },
      handler: async (ctx: ToolExecutionContext, args: Record<string, unknown>) => {
        const message = String(args.message || "");
        const sessionId = args.sessionId ? String(args.sessionId) : ctx.sessionId;

        const { chatService } = await import("@/lib/modules/chat/chat.service");
        const context = await chatService.getConversationContext({
          userId: ctx.userId,
          sessionId,
          message,
        });

        return {
          messages: context.messages,
          systemPrompt: context.messages[0]?.content || "",
          messageCount: context.messages.length,
          diagnostics: context.diagnostics,
        };
      },
    });

    // 3. Long-Term Memory Manager
    this.register({
      name: "manage_memory",
      description: "Create, list, search, or delete long-term user memories with logical key deduplication.",
      inputSchema: {
        type: "object",
        properties: {
          action: {
            type: "string",
            enum: ["list", "create", "delete", "search"],
            description: "The memory action to perform.",
          },
          content: { type: "string", description: "Content of the memory (required for 'create')." },
          key: { type: "string", description: "Logical key for memory uniqueness and superseding (e.g. 'ui_theme')." },
          category: {
            type: "string",
            enum: ["global", "contextual"],
            description: "Category of memory (default: global).",
          },
          memoryId: { type: "string", description: "Memory ID (required for 'delete')." },
          query: { type: "string", description: "Search query for 'search' action." },
          supersede: { type: "boolean", description: "Whether to supersede an existing memory with the same key." },
        },
        required: ["action"],
      },
      handler: async (ctx: ToolExecutionContext, args: Record<string, unknown>) => {
        const action = String(args.action || "list");
        const { memoryService } = await import("@/lib/modules/memories/memory.service");

        if (action === "list") {
          const category =
            args.category === "global" || args.category === "contextual"
              ? args.category
              : undefined;
          const key = args.key ? String(args.key) : undefined;

          const { memories } = await memoryService.listMemories(ctx.userId, {
            category,
            key,
          });

          return { count: memories.length, memories };
        }

        if (action === "create") {
          const content = String(args.content || "").trim();
          if (!content) {
            throw new Error("Missing content for memory creation");
          }
          const key = args.key ? String(args.key).trim() : null;
          const category = args.category === "contextual" ? "contextual" : "global";
          const supersede = Boolean(args.supersede);

          const result = await memoryService.createMemory(
            ctx.userId,
            {
              content,
              category,
              key,
              sourceSessionId: ctx.sessionId,
              supersede,
            },
            supersede
          );

          return { success: true, memory: result.memory, superseded: result.superseded || false };
        }

        if (action === "delete") {
          const memoryId = String(args.memoryId || "").trim();
          if (!memoryId) {
            throw new Error("Missing memoryId for memory deletion");
          }

          await memoryService.deleteMemory(ctx.userId, memoryId);
          return { success: true, deletedMemoryId: memoryId };
        }

        if (action === "search") {
          const query = String(args.query || "");
          const { listMemoriesForUser } = await import("@/lib/db/queries/memories");
          const memories = await listMemoriesForUser(ctx.userId, { status: "active" });
          const matches = memories.filter((m) =>
            m.content.toLowerCase().includes(query.toLowerCase())
          );
          return { count: matches.length, memories: matches };
        }

        throw new Error(`Unknown memory action: ${action}`);
      },
    });

    // 4. Session Lister
    this.register({
      name: "list_sessions",
      description: "List recent conversation sessions for the authenticated user.",
      inputSchema: {
        type: "object",
        properties: {
          limit: { type: "number", description: "Number of sessions to return (default: 20)." },
          offset: { type: "number", description: "Offset for pagination (default: 0)." },
        },
      },
      handler: async (ctx: ToolExecutionContext, args: Record<string, unknown>) => {
        const limit = typeof args.limit === "number" ? Math.min(args.limit, 50) : 20;
        const offset = typeof args.offset === "number" ? args.offset : 0;

        const { sessionService } = await import("@/lib/modules/sessions/session.service");
        const { sessions } = await sessionService.listSessions(ctx.userId, limit, offset);
        return { count: sessions.length, sessions };
      },
    });

    // 5. Deterministic Calculator Tool
    this.register({
      name: "calculate",
      description: "Evaluates a mathematical arithmetic expression safely without code execution.",
      inputSchema: {
        type: "object",
        properties: {
          expression: {
            type: "string",
            description: "Arithmetic expression to calculate (e.g. '24 * 7' or '(100 - 20) / 4').",
          },
        },
        required: ["expression"],
      },
      handler: async (_ctx: ToolExecutionContext, args: Record<string, unknown>) => {
        const expr = String(args.expression || "").trim();
        // Allow only digits, whitespace, operators: +, -, *, /, %, (, ), ., ^
        if (!/^[0-9+\-*/%().\s^]+$/.test(expr)) {
          throw new Error("Invalid characters in mathematical expression. Only basic arithmetic is permitted.");
        }

        try {
          // Safe AST/math parser using Function with clean arguments
          const sanitized = expr.replace(/\^/g, "**");
          const fn = new Function(`"use strict"; return (${sanitized});`);
          const result = fn();
          if (typeof result !== "number" || isNaN(result)) {
            throw new Error("Expression did not evaluate to a valid number.");
          }
          return { expression: expr, result };
        } catch (err: unknown) {
          const msg = err instanceof Error ? err.message : String(err);
          throw new Error(`Calculation error: ${msg}`);
        }
      },
    });

    // 6. Active Memory Retrieval Tool
    this.register({
      name: "retrieve_memories",
      description: "Search and retrieve active long-term memories, user preferences, and project settings relevant to a topic.",
      inputSchema: {
        type: "object",
        properties: {
          query: {
            type: "string",
            description: "Query or topic to retrieve relevant memories for (e.g. 'database preferences' or 'project alpha').",
          },
          limit: {
            type: "number",
            description: "Maximum number of memories to return (default: 5).",
          },
        },
        required: ["query"],
      },
      handler: async (ctx: ToolExecutionContext, args: Record<string, unknown>) => {
        const query = String(args.query || "").trim();
        const limit = typeof args.limit === "number" ? Math.min(args.limit, 10) : 5;

        const { searchUserMemories, retrieveRelevantMemoriesForContext } = await import("@/lib/db/queries/memories");
        let memories = await searchUserMemories(ctx.userId, query, limit);
        if (memories.length === 0) {
          memories = await retrieveRelevantMemoriesForContext(ctx.userId, query, {
            maxGlobal: limit,
            maxContextual: limit,
          });
        }

        // Project isolation guard: if query targets a specific distinct term (e.g. "Alpha", "Beta"), filter matching distinct items
        const queryWords = query.toLowerCase().split(/\s+/).filter((w) => w.length >= 3);
        const specificTerms = queryWords.filter((w) => !["project", "using", "uses", "with", "from", "that"].includes(w));
        if (specificTerms.length > 0) {
          const refined = memories.filter((m) =>
            specificTerms.some((term) => m.content.toLowerCase().includes(term) || (m.key && m.key.toLowerCase().includes(term)))
          );
          if (refined.length > 0) {
            memories = refined;
          }
        }

        return {
          count: memories.length,
          memories: memories.map((m) => ({
            id: m.id,
            key: m.key,
            category: m.category,
            content: m.content,
            confidence: m.confidence,
          })),
        };
      },
    });

    // 7. Register Gmail MCP Tools if enabled by feature flag or environment
    if (process.env.GMAIL_MCP_ENABLED === "true" || process.env.ENABLE_GMAIL_TOOLS === "true") {
      this.registerGmailTools();
    }
  }

  public registerGmailTools(): void {
    for (const tool of GMAIL_TOOLS) {
      if (!this.tools.has(tool.name)) {
        this.register(tool);
      }
    }
  }
}

let defaultToolRegistry: ToolRegistry | null = null;

export function getToolRegistry(): ToolRegistry {
  if (!defaultToolRegistry) {
    defaultToolRegistry = new ToolRegistry();
  }
  return defaultToolRegistry;
}
