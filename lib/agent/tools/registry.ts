import { z } from "zod";
import { ToolDefinition, ToolExecutionContext } from "../types";
import { GMAIL_TOOLS } from "@/lib/modules/mcp/gmail-tools";

/**
 * Deterministic recursive-descent arithmetic parser (no eval / new Function).
 * Supports +, -, *, /, %, ^ (right-associative), unary +/-, and parentheses.
 */
export function evaluateArithmeticExpression(expr: string): number {
  const tokens: Array<{ type: "num"; value: number } | { type: "op"; value: string }> = [];
  let i = 0;

  while (i < expr.length) {
    const ch = expr[i];
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    if (/[0-9.]/.test(ch)) {
      let numStr = "";
      let dotCount = 0;
      while (i < expr.length && /[0-9.]/.test(expr[i])) {
        if (expr[i] === ".") dotCount++;
        if (dotCount > 1) throw new Error("Invalid numeric literal in expression");
        numStr += expr[i++];
      }
      const val = Number(numStr);
      if (!Number.isFinite(val)) throw new Error("Invalid number in expression");
      tokens.push({ type: "num", value: val });
      continue;
    }
    if ("+-*/%^()".includes(ch)) {
      tokens.push({ type: "op", value: ch });
      i++;
      continue;
    }
    throw new Error(`Unexpected character "${ch}" in mathematical expression`);
  }

  let pos = 0;
  const peek = () => tokens[pos];
  const consume = () => tokens[pos++];

  function parseExpression(): number {
    let left = parseTerm();
    while (peek()?.type === "op" && (peek()?.value === "+" || peek()?.value === "-")) {
      const op = consume().value;
      const right = parseTerm();
      left = op === "+" ? left + right : left - right;
    }
    return left;
  }

  function parseTerm(): number {
    let left = parsePower();
    while (
      peek()?.type === "op" &&
      (peek()?.value === "*" || peek()?.value === "/" || peek()?.value === "%")
    ) {
      const op = consume().value;
      const right = parsePower();
      if ((op === "/" || op === "%") && right === 0) {
        throw new Error("Division by zero is not allowed");
      }
      left = op === "*" ? left * right : op === "/" ? left / right : left % right;
    }
    return left;
  }

  function parsePower(): number {
    const base = parseUnary();
    if (peek()?.type === "op" && peek()?.value === "^") {
      consume();
      const exp = parsePower(); // right-associative
      return Math.pow(base, exp);
    }
    return base;
  }

  function parseUnary(): number {
    if (peek()?.type === "op" && (peek()?.value === "+" || peek()?.value === "-")) {
      const op = consume().value;
      const val = parseUnary();
      return op === "-" ? -val : val;
    }
    return parsePrimary();
  }

  function parsePrimary(): number {
    const tok = peek();
    if (!tok) throw new Error("Unexpected end of expression");
    if (tok.type === "num") {
      consume();
      return tok.value;
    }
    if (tok.type === "op" && tok.value === "(") {
      consume();
      const val = parseExpression();
      const close = consume();
      if (!close || close.type !== "op" || close.value !== ")") {
        throw new Error("Mismatched parentheses in expression");
      }
      return val;
    }
    throw new Error(`Unexpected token "${tok.value}" in expression`);
  }

  if (tokens.length === 0) {
    throw new Error("Empty mathematical expression");
  }

  const result = parseExpression();
  if (pos < tokens.length) {
    throw new Error("Unexpected trailing tokens in expression");
  }
  if (!Number.isFinite(result)) {
    throw new Error("Expression did not evaluate to a finite number");
  }
  return result;
}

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

  public listTools(options?: { includeInternal?: boolean }): Array<{
    name: string;
    description: string;
    inputSchema: ToolDefinition["inputSchema"];
    annotations?: {
      readOnlyHint?: boolean;
      destructiveHint?: boolean;
    };
  }> {
    const includeInternal = options?.includeInternal ?? false;
    return Array.from(this.tools.values())
      .filter((t) => includeInternal || !t.internalOnly)
      .map((t) => ({
        name: t.name,
        description: t.description,
        inputSchema: t.inputSchema,
        annotations: {
          readOnlyHint: Boolean(t.isReadOnly),
          destructiveHint: Boolean(t.requiresApproval),
        },
      }));
  }

  private registerDefaultTools(): void {
    // 1. Cross-Session History Search
    this.register({
      name: "search_conversation_history",
      description:
        "Performs cross-session semantic vector and keyword search across past conversation turns.",
      isReadOnly: true,
      readsUntrustedContent: true,
      inputSchema: {
        type: "object",
        properties: {
          query: {
            type: "string",
            description: "Search query or message to find semantically relevant history for.",
          },
          sessionId: {
            type: "string",
            description: "Optional current session ID to exclude from results.",
          },
          limit: {
            type: "number",
            description: "Maximum number of conversational turn excerpts to return (default: 5).",
          },
        },
        required: ["query"],
      },
      validationSchema: z.object({
        query: z.string().trim().min(1, "query is required"),
        sessionId: z.string().optional(),
        limit: z.number().int().min(1).max(20).optional(),
      }),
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

    // 2. Context Summary Diagnostics (internalOnly — excluded from LLM tool calls; returns only safe metadata)
    this.register({
      name: "get_user_context",
      description:
        "Returns non-sensitive aggregate context assembly counts and token metrics for the user's owned session (never exposes system prompts or raw messages).",
      isReadOnly: true,
      internalOnly: true,
      inputSchema: {
        type: "object",
        properties: {
          message: {
            type: "string",
            description: "The current user message to evaluate context metrics for.",
          },
          sessionId: { type: "string", description: "Optional owned session ID." },
        },
        required: ["message"],
      },
      validationSchema: z.object({
        message: z.string().trim().min(1, "message is required"),
        sessionId: z.string().optional(),
      }),
      handler: async (ctx: ToolExecutionContext, args: Record<string, unknown>) => {
        const message = String(args.message || "");
        const sessionId = args.sessionId ? String(args.sessionId) : ctx.sessionId;

        if (sessionId) {
          const { assertSessionOwnership } = await import("@/lib/auth/permissions");
          await assertSessionOwnership(ctx.userId, sessionId);
        }

        const { chatService } = await import("@/lib/modules/chat/chat.service");
        const context = await chatService.getConversationContext({
          userId: ctx.userId,
          sessionId,
          message,
        });

        const diag = context.diagnostics;
        return {
          sessionId: sessionId || null,
          owned: true,
          retrievalMethod: diag?.retrievalMethod || { crossSession: "none", memories: "none" },
          counts: {
            memoriesEvaluated: diag?.memoriesEvaluated.candidateCount ?? 0,
            memoriesIncluded: diag?.memoriesEvaluated.includedCount ?? 0,
            crossSessionCandidates: diag?.crossSessionEvaluated.candidateCount ?? 0,
            crossSessionIncluded: diag?.crossSessionEvaluated.includedCount ?? 0,
          },
          tokenUsage: {
            memories: diag?.tokenUsage.memories ?? 0,
            historicalExcerpts: diag?.tokenUsage.historicalExcerpts ?? 0,
            recentMessages: diag?.tokenUsage.recentMessages ?? 0,
          },
        };
      },
    });

    // 3. Long-Term Memory Manager
    this.register({
      name: "manage_memory",
      description:
        "Create, update/supersede, or delete a specific long-term memory entry by logical key or memoryId (or list exact keys). Prefer retrieve_memories when recalling stored user preferences or searching memory.",
      approvalActionType: "manage_memory_mutation",
      isApprovalRequired: (ctx, args) =>
        Boolean(ctx.tainted && (args.action === "create" || args.action === "delete")),
      prepareApproval: async (_ctx, args) => ({
        args,
        preview: {
          to: "long-term-memory",
          subject: `Memory ${String(args.action || "mutation")}${args.key ? ` (${String(args.key)})` : ""}`,
          body:
            typeof args.content === "string"
              ? args.content
              : `Delete memory ID: ${String(args.memoryId || "")}`,
        },
      }),
      inputSchema: {
        type: "object",
        properties: {
          action: {
            type: "string",
            enum: ["list", "create", "delete", "search"],
            description: "The memory action to perform.",
          },
          content: {
            type: "string",
            description: "Content of the memory (required for 'create').",
          },
          key: {
            type: "string",
            description: "Logical key for memory uniqueness and superseding (e.g. 'ui_theme').",
          },
          category: {
            type: "string",
            enum: ["global", "contextual"],
            description: "Category of memory (default: global).",
          },
          memoryId: { type: "string", description: "Memory ID (required for 'delete')." },
          query: { type: "string", description: "Search query for 'search' action." },
          supersede: {
            type: "boolean",
            description: "Whether to supersede an existing memory with the same key.",
          },
        },
        required: ["action"],
      },
      validationSchema: z.object({
        action: z.enum(["list", "create", "delete", "search"]),
        content: z.string().optional(),
        key: z.string().optional(),
        category: z.enum(["global", "contextual"]).optional(),
        memoryId: z.string().optional(),
        query: z.string().optional(),
        supersede: z.boolean().optional(),
      }),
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
              provenance: "agent_tool",
              tainted: Boolean(ctx.tainted),
              confirmed: !ctx.tainted,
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
      isReadOnly: true,
      inputSchema: {
        type: "object",
        properties: {
          limit: { type: "number", description: "Number of sessions to return (default: 20)." },
          offset: { type: "number", description: "Offset for pagination (default: 0)." },
        },
      },
      validationSchema: z.object({
        limit: z.number().int().min(1).max(50).optional(),
        offset: z.number().int().min(0).optional(),
      }),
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
      isReadOnly: true,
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
      validationSchema: z.object({
        expression: z.string().trim().min(1, "expression is required"),
      }),
      handler: async (_ctx: ToolExecutionContext, args: Record<string, unknown>) => {
        const expr = String(args.expression || "").trim();
        if (!/^[0-9+\-*/%().\s^]+$/.test(expr)) {
          throw new Error(
            "Invalid characters in mathematical expression. Only basic arithmetic is permitted."
          );
        }

        try {
          const result = evaluateArithmeticExpression(expr);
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
      description:
        "Primary read tool to recall, list, and search active long-term memories, stored user preferences, and project settings.",
      isReadOnly: true,
      inputSchema: {
        type: "object",
        properties: {
          query: {
            type: "string",
            description:
              "Query or topic to retrieve relevant memories for (e.g. 'database preferences' or 'project alpha').",
          },
          limit: {
            type: "number",
            description: "Maximum number of memories to return (default: 5).",
          },
        },
        required: ["query"],
      },
      validationSchema: z.object({
        query: z.string().trim().min(1, "query is required"),
        limit: z.number().int().min(1).max(10).optional(),
      }),
      handler: async (ctx: ToolExecutionContext, args: Record<string, unknown>) => {
        const query = String(args.query || "").trim();
        const limit = typeof args.limit === "number" ? Math.min(args.limit, 10) : 5;

        const { searchUserMemories, retrieveRelevantMemoriesForContext } =
          await import("@/lib/db/queries/memories");
        let memories = await searchUserMemories(ctx.userId, query, limit);
        if (memories.length === 0) {
          memories = await retrieveRelevantMemoriesForContext(ctx.userId, query, {
            maxGlobal: limit,
            maxContextual: limit,
          });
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
