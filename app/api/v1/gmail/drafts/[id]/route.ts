import { requireUser } from "@/lib/auth/require-user";
import { gmailService } from "@/lib/integrations/gmail/gmail-service";
import { withApiHandler } from "@/lib/api/error-handler";
import { apiSuccess } from "@/lib/api/responses";

export const GET = withApiHandler(async (req: Request, context: unknown) => {
  const user = await requireUser(req);
  const { params } = context as { params: Promise<{ id: string }> };
  const { id } = await params;

  const draft = await gmailService.getDraft(user.id, id);
  return apiSuccess({ draft });
});

export const PATCH = withApiHandler(async (req: Request, context: unknown) => {
  const user = await requireUser(req);
  const { params } = context as { params: Promise<{ id: string }> };
  const { id } = await params;
  const body = await req.json();

  const draft = await gmailService.updateDraft(user.id, id, body);
  return apiSuccess({ draft });
});

export const DELETE = withApiHandler(async (req: Request, context: unknown) => {
  const user = await requireUser(req);
  const { params } = context as { params: Promise<{ id: string }> };
  const { id } = await params;

  const success = await gmailService.deleteDraft(user.id, id);
  return apiSuccess({ success, draftId: id, status: "deleted" });
});
