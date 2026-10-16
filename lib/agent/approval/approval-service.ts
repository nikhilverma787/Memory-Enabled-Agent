import { query, withTransaction } from "@/lib/db/client";
import { hashCanonicalPayload } from "@/lib/security/encryption";
import { ApiError } from "@/lib/api/api-error";
import {
  PendingActionRecord,
  PendingActionPayload,
  PendingActionStatus,
} from "@/lib/integrations/gmail/gmail-types";
import { gmailService, GmailApiError } from "@/lib/integrations/gmail/gmail-service";
import { logger } from "@/lib/observability/logger";

export interface CreateActionInput {
  userId: string;
  sessionId?: string | null;
  actionType: string;
  payload: PendingActionPayload;
  expiresInHours?: number;
}

export interface ApproveActionOptions {
  providedHash?: string;
  confirmed?: boolean;
  expectedPayload?: {
    to?: string;
    subject?: string;
    body?: string;
    draftId?: string;
  };
}

export function serializeSafePendingAction(action: PendingActionRecord) {
  return {
    id: action.id,
    userId: action.user_id,
    sessionId: action.session_id,
    actionType: action.action_type,
    payload: action.payload,
    status: action.status,
    executionResult: action.execution_result,
    errorMessage: action.error_message,
    expiresAt: action.expires_at,
    approvedAt: action.approved_at,
    executedAt: action.executed_at,
    createdAt: action.created_at,
    updatedAt: action.updated_at,
  };
}

export class ApprovalService {
  /**
   * Records a pending sensitive action that requires human review and confirmation.
   */
  async createPendingAction(input: CreateActionInput): Promise<PendingActionRecord> {
    const { userId, sessionId, actionType, payload, expiresInHours = 24 } = input;

    // 1. Calculate canonical cryptographic SHA-256 hash
    const contentHash = hashCanonicalPayload(payload as Record<string, unknown>);

    const expiresAt = new Date(Date.now() + expiresInHours * 3600 * 1000).toISOString();

    const res = await query<PendingActionRecord>(
      `INSERT INTO public.pending_actions (
         user_id, session_id, action_type, payload,
         content_hash, status, expires_at
       )
       VALUES ($1, (SELECT id FROM public.sessions WHERE id = $2 AND user_id = $1), $3, $4, $5, 'waiting_for_approval', $6)
       RETURNING id, user_id, session_id, action_type, payload,
                 content_hash, status, execution_result, error_message,
                 expires_at, approved_at, executed_at, created_at, updated_at`,
      [userId, sessionId || null, actionType, JSON.stringify(payload), contentHash, expiresAt]
    );

    const action = res.rows[0];

    // 2. Append audit log
    await this.logAuditEvent(action.id, userId, "created", "agent", {
      actionType,
      recipient: payload.to,
      subject: payload.subject,
    });

    logger.info("Created pending action requiring human approval", {
      actionId: action.id,
      userId,
      actionType,
      contentHash,
    });

    return action;
  }

  /**
   * Retrieves a pending action ensuring multi-tenant ownership
   */
  async getAction(userId: string, actionId: string): Promise<PendingActionRecord | null> {
    const res = await query<PendingActionRecord>(
      `SELECT id, user_id, session_id, action_type, payload,
              content_hash, status, execution_result, error_message,
              expires_at, approved_at, executed_at, created_at, updated_at
       FROM public.pending_actions
       WHERE id = $1 AND user_id = $2`,
      [actionId, userId]
    );
    return res.rows[0] || null;
  }

  /**
   * Lists all pending actions for the user
   */
  async listPendingActions(userId: string): Promise<PendingActionRecord[]> {
    const res = await query<PendingActionRecord>(
      `SELECT id, user_id, session_id, action_type, payload,
              content_hash, status, execution_result, error_message,
              expires_at, approved_at, executed_at, created_at, updated_at
       FROM public.pending_actions
       WHERE user_id = $1 AND status = 'waiting_for_approval' AND expires_at > now()
       ORDER BY created_at DESC`,
      [userId]
    );
    return res.rows;
  }

  /**
   * Approves and executes a pending action with strict hash verification & atomic locking.
   */
  async approveAndExecuteAction(
    userId: string,
    actionId: string,
    confirmation?: string | ApproveActionOptions
  ): Promise<{ status: PendingActionStatus; result?: Record<string, unknown>; error?: string }> {
    const providedHash =
      typeof confirmation === "string" ? confirmation : confirmation?.providedHash;
    const expectedPayload =
      typeof confirmation === "object" ? confirmation?.expectedPayload : undefined;

    // 1. Atomic Transaction to lock and transition state from WAITING_FOR_APPROVAL to SENDING
    const actionToExecute = await withTransaction(async (client) => {
      // Fetch and row-lock the action
      const res = await client.query<PendingActionRecord>(
        `SELECT id, user_id, session_id, action_type, payload,
                content_hash, status, execution_result, error_message,
                expires_at, approved_at, executed_at, created_at, updated_at
         FROM public.pending_actions
         WHERE id = $1 AND user_id = $2
         FOR UPDATE`,
        [actionId, userId]
      );

      const action = res.rows[0];
      if (!action) {
        throw ApiError.notFound("Action not found or unauthorized");
      }

      // State verification
      if (action.status !== "waiting_for_approval") {
        throw ApiError.badRequest(
          `Action cannot be approved because current status is '${action.status}'`
        );
      }

      // Expiration check
      if (new Date(action.expires_at).getTime() < Date.now()) {
        await client.query(
          `UPDATE public.pending_actions SET status = 'expired', updated_at = now() WHERE id = $1`,
          [actionId]
        );
        await this.logAuditEvent(actionId, userId, "expired", "system", {}, client);
        return { action, expired: true, tampered: false };
      }

      // Content Integrity & Hash Verification
      const currentPayloadHash = hashCanonicalPayload(action.payload as Record<string, unknown>);
      if (currentPayloadHash !== action.content_hash) {
        await client.query(
          `UPDATE public.pending_actions SET status = 'failed', error_message = 'Content hash mismatch: action payload tampered with', updated_at = now() WHERE id = $1`,
          [actionId]
        );
        await this.logAuditEvent(
          actionId,
          userId,
          "send_failed",
          "system",
          { reason: "tampered", error: "Content hash mismatch" },
          client
        );
        return { action, expired: false, tampered: true };
      }

      if (providedHash && providedHash !== action.content_hash) {
        throw ApiError.badRequest(
          "Approval rejected: Provided confirmation hash does not match action payload"
        );
      }

      if (expectedPayload) {
        const p = (action.payload || {}) as Record<string, unknown>;
        for (const field of ["to", "subject", "body", "draftId"] as const) {
          const expectedVal = expectedPayload[field];
          if (expectedVal !== undefined && String(p[field] ?? "") !== String(expectedVal)) {
            throw ApiError.badRequest(
              `Approval rejected: Action '${field}' changed since preview was loaded`
            );
          }
        }
      }

      // Atomic state transition: WAITING_FOR_APPROVAL -> SENDING
      await client.query(
        `UPDATE public.pending_actions
         SET status = 'sending', approved_at = now(), updated_at = now()
         WHERE id = $1`,
        [actionId]
      );

      await this.logAuditEvent(actionId, userId, "approved", "user", {}, client);
      await this.logAuditEvent(actionId, userId, "send_started", "system", {}, client);

      return { action, expired: false, tampered: false };
    });

    if (actionToExecute.expired) {
      throw ApiError.badRequest("Action has expired and cannot be approved");
    }

    if (actionToExecute.tampered) {
      throw ApiError.badRequest(
        "Approval rejected: Content hash mismatch detected (payload was modified)"
      );
    }

    const { action } = actionToExecute;

    // 2. Perform external dispatch OUTSIDE database transaction locks
    try {
      let executionResult: Record<string, unknown> = {};

      if (action.action_type === "gmail_send_email") {
        const sendPayload = action.payload;

        if (sendPayload.accountEmail) {
          const { gmailOAuth } = await import("@/lib/integrations/gmail/gmail-oauth");
          const status = await gmailOAuth.getConnectionStatus(userId).catch(() => null);
          if (status?.connected && status.email && status.email !== sendPayload.accountEmail) {
            throw new Error(
              `Connected Gmail account (${status.email}) does not match approved sender account (${sendPayload.accountEmail}).`
            );
          }
        }

        if (sendPayload.draftId && sendPayload.draftId !== "draft-preview") {
          // Verify live Gmail draft still exists and matches approved content before dispatching
          let liveDraft;
          try {
            liveDraft = await gmailService.getDraft(userId, String(sendPayload.draftId));
          } catch (fetchErr) {
            const isNotFound =
              (fetchErr instanceof GmailApiError && fetchErr.statusCode === 404) ||
              (fetchErr instanceof Error && fetchErr.message.includes("(404)"));
            if (isNotFound) {
              throw new Error(
                "Approved Gmail draft no longer exists (it may have been deleted externally). Create a new draft and obtain renewed approval."
              );
            }
            throw fetchErr;
          }

          const liveTo = (liveDraft.message?.recipient || "").trim();
          const liveSubject = (liveDraft.message?.subject || "").trim();
          const liveBody = (liveDraft.message?.bodyText || "").trim();
          const expectedTo = (sendPayload.to || "").trim();
          const expectedSubject = (sendPayload.subject || "").trim();
          const expectedBody = (sendPayload.body || "").trim();

          if (
            liveTo !== expectedTo ||
            liveSubject !== expectedSubject ||
            (expectedBody && liveBody && liveBody !== expectedBody)
          ) {
            throw new Error(
              "Live Gmail draft content changed after the approval request was created. Renewed human approval is required."
            );
          }

          executionResult = await gmailService.sendDraft(userId, liveDraft.id);
        } else {
          executionResult = await gmailService.sendEmail(userId, {
            to: sendPayload.to,
            subject: sendPayload.subject,
            body: sendPayload.body,
            cc: sendPayload.cc,
            bcc: sendPayload.bcc,
            threadId: sendPayload.threadId,
          });
        }
      } else if (action.action_type === "gmail_trash_email") {
        const messageId = String(action.payload.messageId || "");
        await gmailService.trashMessage(userId, messageId);
        executionResult = { success: true, messageId, status: "trashed" };
      } else if (action.action_type === "gmail_archive_email") {
        const messageId = String(action.payload.messageId || "");
        await gmailService.modifyMessageLabels(userId, messageId, [], ["INBOX"]);
        executionResult = { success: true, messageId, status: "archived" };
      } else if (action.action_type === "gmail_delete_draft") {
        const draftId = String(action.payload.draftId || "");
        const success = await gmailService.deleteDraft(userId, draftId);
        await this.supersedeDraftPendingActions(userId, draftId).catch(() => 0);
        executionResult = { success, draftId, status: "deleted" };
      } else if (action.action_type === "manage_memory_mutation") {
        const { memoryService } = await import("@/lib/modules/memories/memory.service");
        const memAction = String(action.payload.action || "");
        if (memAction === "create") {
          const memRes = await memoryService.createMemory(
            userId,
            {
              content: String(action.payload.content || ""),
              category: action.payload.category === "contextual" ? "contextual" : "global",
              key: action.payload.key ? String(action.payload.key) : null,
              sourceSessionId: action.session_id || undefined,
              supersede: Boolean(action.payload.supersede),
              provenance: "agent_tool",
              tainted: false,
              confirmed: true,
            },
            Boolean(action.payload.supersede)
          );
          executionResult = { success: true, memoryId: memRes.memory.id, action: "create" };
        } else if (memAction === "delete") {
          const deleted = await memoryService.deleteMemory(
            userId,
            String(action.payload.memoryId || "")
          );
          executionResult = { success: deleted, action: "delete" };
        } else {
          throw new Error(`Unsupported memory approval operation: ${memAction}`);
        }
      } else {
        throw new Error(`Unsupported pending action type: ${action.action_type}`);
      }

      // 3. Success state transition: SENDING -> SENT
      await query(
        `UPDATE public.pending_actions
         SET status = 'sent', execution_result = $2, executed_at = now(), updated_at = now()
         WHERE id = $1`,
        [actionId, JSON.stringify(executionResult)]
      );

      await this.logAuditEvent(actionId, userId, "send_succeeded", "system", executionResult);

      logger.info("Pending action approved and executed successfully", {
        actionId,
        userId,
        actionType: action.action_type,
      });

      return { status: "sent", result: executionResult };
    } catch (err: unknown) {
      const errorMsg = err instanceof Error ? err.message : String(err);
      logger.error("Failed executing approved action", { actionId, userId, error: errorMsg });

      // If uncertain outcome (5xx, 408, or network abort/timeout), mark UNKNOWN to prevent duplicate sends
      const isUncertain =
        err instanceof GmailApiError
          ? err.statusCode >= 500 || err.statusCode === 408
          : errorMsg.toLowerCase().includes("timeout") || errorMsg.toLowerCase().includes("abort");
      const nextStatus = isUncertain ? "unknown" : "failed";

      await query(
        `UPDATE public.pending_actions
         SET status = $2, error_message = $3, updated_at = now()
         WHERE id = $1`,
        [actionId, nextStatus, errorMsg]
      );

      await this.logAuditEvent(actionId, userId, "send_failed", "system", {
        error: errorMsg,
        status: nextStatus,
      });

      return { status: nextStatus, error: errorMsg };
    }
  }

  /**
   * Cancels superseded waiting_for_approval send actions tied to a draftId when updated.
   */
  async supersedeDraftPendingActions(userId: string, draftId: string): Promise<number> {
    const res = await query<{ id: string }>(
      `UPDATE public.pending_actions
       SET status = 'cancelled',
           error_message = 'Superseded by updated draft content',
           updated_at = now()
       WHERE user_id = $1
         AND action_type = 'gmail_send_email'
         AND status = 'waiting_for_approval'
         AND payload->>'draftId' = $2
       RETURNING id`,
      [userId, draftId]
    );
    return res.rowCount ?? 0;
  }

  /**
   * Rejects / cancels a pending action
   */
  async rejectAction(userId: string, actionId: string, reason?: string): Promise<boolean> {
    const res = await query(
      `UPDATE public.pending_actions
       SET status = 'cancelled', error_message = $3, updated_at = now()
       WHERE id = $1 AND user_id = $2 AND status = 'waiting_for_approval'`,
      [actionId, userId, reason || "Cancelled by user"]
    );

    const success = (res.rowCount ?? 0) > 0;
    if (success) {
      await this.logAuditEvent(actionId, userId, "rejected", "user", { reason });
      logger.info("Pending action rejected/cancelled", { actionId, userId });
    }
    return success;
  }

  private async logAuditEvent(
    actionId: string,
    userId: string,
    eventType: string,
    actor: "user" | "system" | "agent",
    metadata: Record<string, unknown> = {},
    dbClient?: { query: (text: string, params: unknown[]) => Promise<unknown> }
  ): Promise<void> {
    try {
      const runner = dbClient || { query };
      await runner.query(
        `INSERT INTO public.action_audit_log (action_id, user_id, event_type, actor, metadata)
         VALUES ($1, $2, $3, $4, $5)`,
        [actionId, userId, eventType, actor, JSON.stringify(metadata)]
      );
    } catch (err) {
      logger.warn("Failed recording action audit log event", { actionId, eventType, err });
      if (dbClient) {
        // Inside an active transaction, rethrow so the transaction rolls back cleanly rather than staying aborted
        throw err;
      }
    }
  }
}

export const approvalService = new ApprovalService();
