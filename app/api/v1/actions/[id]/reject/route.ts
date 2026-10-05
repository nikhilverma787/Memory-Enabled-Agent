import { requireUser } from "@/lib/auth/require-user";
import { approvalService } from "@/lib/agent/approval/approval-service";
import { withApiHandler } from "@/lib/api/error-handler";
import { apiSuccess } from "@/lib/api/responses";

export const POST = withApiHandler(async (req: Request, context: unknown) => {
  const user = await requireUser(req);
  const { params } = context as { params: Promise<{ id: string }> };
  const { id } = await params;

  let reason: string | undefined;
  try {
    const body = (await req.json()) as { reason?: string };
    reason = body?.reason;
  } catch {
    // Body is optional
  }

  const success = await approvalService.rejectAction(user.id, id, reason);
  return apiSuccess({ success, status: "cancelled" }, 200);
});
