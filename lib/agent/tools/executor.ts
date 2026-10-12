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

    // 3. Schema & Required Fields Validation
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

    // 4. Human-in-the-Loop Approval Boundary (enforced at executor across ALL entry points: graph & MCP)
    if (tool.requiresApproval && !context.approvedActionId) {
      let resolvedArgs: Record<string, unknown> = { ...args };
      let previewTo = typeof args.to === "string" ? args.to : "";
      let previewSubject = typeof args.subject === "string" ? args.subject : tool.name;
      let previewBody = typeof args.body === "string" ? args.body : JSON.stringify(args);

      // Resolve messageId -> draftId and verify draft exists before queuing deletion approval
      if (tool.name === "gmail_delete_draft" && typeof args.draftId === "string") {
        const candidateId = args.draftId.trim();
        let resolved: {
          draftId: string;
          draft: { message?: { recipient?: string; subject?: string; snippet?: string } };
        } | null = null;
        let connected = false;
        try {
          const { gmailOAuth } = await import("@/lib/integrations/gmail/gmail-oauth");
          const status = await gmailOAuth.getConnectionStatus(context.userId);
          connected = status.connected;
          if (connected) {
            const { gmailService } = await import("@/lib/integrations/gmail/gmail-service");
            resolved = await gmailService.resolveDraftId(context.userId, candidateId);
          }
        } catch {
          // If OAuth / DB lookup is unavailable (e.g., isolated unit test), allow approval queue creation
        }

        if (connected && !resolved) {
          const durationMs = Date.now() - start;
          const result: ToolExecutionResult = {
            toolName,
            status: "rejected",
            args,
            error: `Gmail draft "${candidateId}" was not found. Call gmail_list_drafts to inspect existing drafts and pass a valid draftId (or use gmail_trash_email for a non-draft message).`,
            durationMs,
          };
          await this.recordAudit(context, result);
          return result;
        }

        if (resolved) {
          resolvedArgs = { ...resolvedArgs, draftId: resolved.draftId };
          previewTo = resolved.draft.message?.recipient || previewTo;
          previewSubject = `Delete draft: ${resolved.draft.message?.subject || resolved.draftId}`;
          previewBody = resolved.draft.message?.snippet || `Draft ID: ${resolved.draftId}`;
        }
      }

      const { approvalService } = await import("@/lib/agent/approval/approval-service");
      const preview = {
        to: previewTo,
        subject: previewSubject,
        body: previewBody,
      };
      const action = await approvalService.createPendingAction({
        userId: context.userId,
        sessionId: context.sessionId,
        actionType: tool.approvalActionType || tool.name,
        payload: {
          ...preview,
          ...resolvedArgs,
        },
      });
      const durationMs = Date.now() - start;
      const result: ToolExecutionResult = {
        toolName,
        status: "rejected",
        args: resolvedArgs,
        result: {
          status: "waiting_for_approval",
          actionId: action.id,
          contentHash: action.content_hash,
          preview,
        },
        error: `APPROVAL_REQUIRED:${action.id}`,
        durationMs,
      };
      await this.recordAudit(context, result);
      return result;
    }

    // 5. Time-bounded Execution Sandbox
    const controller = new AbortController();
    const timeoutHandle = setTimeout(() => controller.abort(), effectiveTimeout);

    try {
      const toolPromise = tool.handler(
        {
          ...context,
          signal: controller.signal,
        },
        args
      );

      const timeoutPromise = new Promise<never>((_, reject) => {
        controller.signal.addEventListener("abort", () => {
          reject(new Error(`Tool execution timed out after ${effectiveTimeout}ms`));
        });
      });

      const data = await Promise.race([toolPromise, timeoutPromise]);
      clearTimeout(timeoutHandle);

      const durationMs = Date.now() - start;
      const result: ToolExecutionResult = {
        toolName,
        status: "success",
        args,
        result: data,
        durationMs,
      };

      await this.recordAudit(context, result);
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
