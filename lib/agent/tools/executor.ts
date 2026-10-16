import { ToolExecutionContext, ToolExecutionResult } from "../types";
import { ToolRegistry, getToolRegistry } from "./registry";
import { query } from "@/lib/db/client";
import { logger } from "@/lib/observability/logger";

export interface ToolExecutorConfig {
  timeoutMs?: number;
  registry?: ToolRegistry;
}

export class ToolExecutor {
  private registry: ToolRegistry;
  private defaultTimeoutMs: number;

  constructor(config: ToolExecutorConfig = {}) {
    this.registry = config.registry || getToolRegistry();
    this.defaultTimeoutMs = config.timeoutMs || 10000;
  }

  async executeTool(
    toolName: string,
    args: Record<string, unknown>,
    context: ToolExecutionContext,
    timeoutMs?: number
  ): Promise<ToolExecutionResult> {
    const start = Date.now();
    const effectiveTimeout = timeoutMs || this.defaultTimeoutMs;

    logger.info("Executing tool call", {
      toolName,
      userId: context.userId,
      sessionId: context.sessionId,
    });

    // 1. Tool Existence Check
    const tool = this.registry.get(toolName);
    if (!tool) {
      const durationMs = Date.now() - start;
      const result: ToolExecutionResult = {
        toolName,
        status: "rejected",
        args,
        error: `Tool "${toolName}" is not registered in the tool catalog.`,
        durationMs,
      };
      await this.recordAudit(context, result);
      return result;
    }

    // 2. Authentication & Permission Check
    if (tool.requiresAuth !== false && !context.userId) {
      const durationMs = Date.now() - start;
      const result: ToolExecutionResult = {
        toolName,
        status: "rejected",
        args,
        error: `Unauthorized: Tool "${toolName}" requires an authenticated user identity.`,
        durationMs,
      };
      await this.recordAudit(context, result);
      return result;
    }

    // 3. Schema & Required Fields Validation (preserve Zod transforms/defaults cleanly)
    let validatedArgs: Record<string, unknown> = args;
    if (tool.validationSchema) {
      const parsed = tool.validationSchema.safeParse(args);
      if (!parsed.success) {
        const durationMs = Date.now() - start;
        const errorMsg = parsed.error.errors
          .map((e) => `${e.path.join(".")}: ${e.message}`)
          .join(", ");
        const result: ToolExecutionResult = {
          toolName,
          status: "rejected",
          args,
          error: `Argument validation failed: ${errorMsg}`,
          durationMs,
        };
        await this.recordAudit(context, result);
        return result;
      }
      if (parsed.data && typeof parsed.data === "object") {
        validatedArgs = parsed.data as Record<string, unknown>;
      }
    } else if (tool.inputSchema.required) {
      for (const reqField of tool.inputSchema.required) {
        if (args[reqField] === undefined || args[reqField] === null || args[reqField] === "") {
          const durationMs = Date.now() - start;
          const result: ToolExecutionResult = {
            toolName,
            status: "rejected",
            args,
            error: `Missing required argument: "${reqField}" for tool "${toolName}".`,
            durationMs,
          };
          await this.recordAudit(context, result);
          return result;
        }
      }
    }

    // Resolve persistent cross-request taint window (covers stateless MCP calls)
    let effectiveTainted = Boolean(context.tainted);
    if (!effectiveTainted && context.userId) {
      const { hasActiveUserTaintWindow } = await import("@/lib/db/queries/memories");
      effectiveTainted = await hasActiveUserTaintWindow(context.userId).catch(() => false);
    }
    const effectiveContext: ToolExecutionContext = { ...context, tainted: effectiveTainted };

    // 4. Human-in-the-Loop Approval Boundary (enforced at executor across ALL entry points: graph & MCP)
    const approvalNeeded =
      typeof tool.isApprovalRequired === "function"
        ? tool.isApprovalRequired(effectiveContext, validatedArgs)
        : Boolean(tool.requiresApproval);

    if (approvalNeeded && !effectiveContext.approvedActionId) {
      let resolvedArgs: Record<string, unknown> = { ...validatedArgs };
      let preview: { to?: string; subject?: string; body?: string } = {
        to: typeof validatedArgs.to === "string" ? validatedArgs.to : "",
        subject: typeof validatedArgs.subject === "string" ? validatedArgs.subject : tool.name,
        body:
          typeof validatedArgs.body === "string"
            ? validatedArgs.body
            : JSON.stringify(validatedArgs),
      };

      if (typeof tool.prepareApproval === "function") {
        const prepared = await tool.prepareApproval(effectiveContext, validatedArgs);
        if (prepared.rejectError) {
          const durationMs = Date.now() - start;
          const result: ToolExecutionResult = {
            toolName,
            status: "rejected",
            args: validatedArgs,
            error: prepared.rejectError,
            durationMs,
          };
          await this.recordAudit(effectiveContext, result);
          return result;
        }
        if (prepared.args) {
          resolvedArgs = prepared.args;
        }
        if (prepared.preview) {
          preview = prepared.preview;
        }
      }

      const { approvalService } = await import("@/lib/agent/approval/approval-service");
      const normalizedPreview = {
        to: preview.to || "",
        subject: preview.subject || tool.name,
        body: preview.body || JSON.stringify(resolvedArgs),
      };
      const actionType = tool.approvalActionType || tool.name;
      const action = await approvalService.createPendingAction({
        userId: effectiveContext.userId,
        sessionId: effectiveContext.sessionId,
        actionType,
        payload: {
          ...normalizedPreview,
          ...resolvedArgs,
        },
      });
      const durationMs = Date.now() - start;
      // Do NOT return contentHash inside agent/MCP tool outputs
      const result: ToolExecutionResult = {
        toolName,
        status: "rejected",
        args: resolvedArgs,
        result: {
          status: "waiting_for_approval",
          actionId: action.id,
          actionType,
          preview: normalizedPreview,
        },
        error: `APPROVAL_REQUIRED:${action.id}`,
        durationMs,
      };
      await this.recordAudit(effectiveContext, result);
      return result;
    }

    // 5. Time-bounded Execution Sandbox
    const controller = new AbortController();
    const timeoutHandle = setTimeout(() => controller.abort(), effectiveTimeout);

    try {
      const toolPromise = tool.handler(
        {
          ...effectiveContext,
          signal: controller.signal,
        },
        validatedArgs
      );

      const timeoutPromise = new Promise<never>((_, reject) => {
        controller.signal.addEventListener("abort", () => {
          reject(new Error(`Tool execution timed out after ${effectiveTimeout}ms`));
        });
      });

      const data = await Promise.race([toolPromise, timeoutPromise]);
      clearTimeout(timeoutHandle);

      // Persist untrusted-content ingestion taint monotonically for both LangGraph & stateless MCP
      if (tool.readsUntrustedContent && effectiveContext.userId) {
        const { markUserTaintWindow } = await import("@/lib/db/queries/memories");
        await markUserTaintWindow(effectiveContext.userId, tool.name).catch(() => {});
      }

      const durationMs = Date.now() - start;
      const result: ToolExecutionResult = {
        toolName,
        status: "success",
        args: validatedArgs,
        result: data,
        durationMs,
      };

      await this.recordAudit(effectiveContext, result);
      return result;
    } catch (err: unknown) {
      clearTimeout(timeoutHandle);
      const durationMs = Date.now() - start;
      const isTimeout =
        controller.signal.aborted ||
        (err instanceof Error && err.message.toLowerCase().includes("timed out"));

      const result: ToolExecutionResult = {
        toolName,
        status: isTimeout ? "timed_out" : "failed",
        args,
        error: err instanceof Error ? err.message : String(err),
        durationMs,
      };

      await this.recordAudit(context, result);
      return result;
    }
  }

  private async recordAudit(
    context: ToolExecutionContext,
    result: ToolExecutionResult
  ): Promise<void> {
    const validUserId =
      context.userId && context.userId.trim() !== "" ? context.userId.trim() : null;
    if (!validUserId) {
      // tool_executions table requires non-null user_id foreign key
      return;
    }

    try {
      await query(
        `INSERT INTO public.tool_executions (
           user_id, session_id, client_turn_id, message_id,
           tool_name, arguments, result, status, error_message, duration_ms
         )
         VALUES (
           $1,
           (SELECT id FROM public.sessions WHERE id = $2 AND user_id = $1),
           $3, $4, $5, $6, $7, $8, $9, $10
         )`,
        [
          validUserId,
          context.sessionId || null,
          context.clientTurnId || null,
          context.messageId || null,
          result.toolName,
          JSON.stringify(result.args),
          result.result !== undefined ? JSON.stringify(result.result) : null,
          result.status,
          result.error || null,
          result.durationMs,
        ]
      );
    } catch (auditErr) {
      // Audit failure must never crash the operational pipeline, but log warning
      logger.warn("Failed to record tool execution audit", { error: String(auditErr) });
    }
  }
}

let defaultToolExecutor: ToolExecutor | null = null;

export function getToolExecutor(): ToolExecutor {
  if (!defaultToolExecutor) {
    defaultToolExecutor = new ToolExecutor();
  }
  return defaultToolExecutor;
}
