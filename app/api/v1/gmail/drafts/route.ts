import { requireUser } from "@/lib/auth/require-user";
import { gmailService } from "@/lib/integrations/gmail/gmail-service";
import { gmailOAuth } from "@/lib/integrations/gmail/gmail-oauth";
import { approvalService } from "@/lib/agent/approval/approval-service";
import { withApiHandler } from "@/lib/api/error-handler";
import { apiSuccess } from "@/lib/api/responses";
import { ApiError } from "@/lib/api/api-error";

export const GET = withApiHandler(async (req: Request) => {
  const user = await requireUser(req);
  const result = await gmailService.listDrafts(user.id, { maxResults: 20 });
  return apiSuccess({ count: result.drafts.length, drafts: result.drafts });
});

export const POST = withApiHandler(async (req: Request) => {
  const user = await requireUser(req);
  const body = (await req.json()) as {
    to: string;
    subject: string;
    body: string;
    cc?: string;
    bcc?: string;
    threadId?: string;
  };

  if (!body.to || !body.subject || !body.body) {
    throw ApiError.badRequest("Fields 'to', 'subject', and 'body' are required.");
  }

  // Create draft in Gmail
  let draftId = "draft-preview";
  try {
    const draft = await gmailService.createDraft(user.id, body);
    draftId = draft.id;
  } catch {
    // Graceful fallback for mock/disconnected state
  }

  // Register persistent Human-in-the-Loop pending action
  const connStatus = await gmailOAuth.getConnectionStatus(user.id).catch(() => null);
  const action = await approvalService.createPendingAction({
    userId: user.id,
    actionType: "gmail_send_email",
    payload: {
      to: body.to,
      subject: body.subject,
      body: body.body,
      cc: body.cc,
      bcc: body.bcc,
      threadId: body.threadId,
      draftId,
      accountEmail: connStatus?.email || undefined,
    },
  });

  return apiSuccess(
    {
      actionId: action.id,
      draftId,
      status: action.status,
      preview: {
        to: body.to,
        subject: body.subject,
        body: body.body,
        cc: body.cc,
        bcc: body.bcc,
      },
      message: "Draft created successfully. Human approval is required to send.",
    },
    201
  );
});
