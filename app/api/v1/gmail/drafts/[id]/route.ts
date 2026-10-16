import { z } from "zod";
import { requireUser, requireInteractiveUser } from "@/lib/auth/require-user";
import { gmailService } from "@/lib/integrations/gmail/gmail-service";
import { gmailOAuth } from "@/lib/integrations/gmail/gmail-oauth";
import { approvalService } from "@/lib/agent/approval/approval-service";
import { withApiHandler } from "@/lib/api/error-handler";
import { apiSuccess } from "@/lib/api/responses";

const updateDraftSchema = z.object({
  to: z.string().trim().min(1, "to is required"),
  subject: z.string().trim().min(1, "subject is required"),
  body: z.string().trim().min(1, "body is required"),
  cc: z.string().optional(),
  bcc: z.string().optional(),
  threadId: z.string().optional(),
});

export const GET = withApiHandler(async (req: Request, context: unknown) => {
  const user = await requireUser(req);
  const { params } = context as { params: Promise<{ id: string }> };
  const { id } = await params;

  const draft = await gmailService.getDraft(user.id, id);
  return apiSuccess({ draft });
});

export const PATCH = withApiHandler(async (req: Request, context: unknown) => {
  const user = await requireInteractiveUser(req);
  const { params } = context as { params: Promise<{ id: string }> };
  const { id } = await params;
  const parsed = updateDraftSchema.parse(await req.json());

  const draft = await gmailService.updateDraft(user.id, id, parsed);
  const targetDraftId = draft.id || id;
  const connStatus = await gmailOAuth.getConnectionStatus(user.id).catch(() => null);

  await approvalService.supersedeDraftPendingActions(user.id, targetDraftId);
  const newAction = await approvalService.createPendingAction({
    userId: user.id,
    actionType: "gmail_send_email",
    payload: {
      to: parsed.to,
      subject: parsed.subject,
      body: parsed.body,
      cc: parsed.cc,
      bcc: parsed.bcc,
      threadId: parsed.threadId || draft.message?.threadId,
      draftId: targetDraftId,
      accountEmail: connStatus?.email || undefined,
    },
  });

  return apiSuccess({
    draft,
    actionId: newAction.id,
    status: "waiting_for_approval",
  });
});

export const DELETE = withApiHandler(async (req: Request, context: unknown) => {
  const user = await requireInteractiveUser(req);
  const { params } = context as { params: Promise<{ id: string }> };
  const { id } = await params;

  const success = await gmailService.deleteDraft(user.id, id);
  await approvalService.supersedeDraftPendingActions(user.id, id);
  return apiSuccess({ success, draftId: id, status: "deleted" });
});
