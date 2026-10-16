import { requireInteractiveUser } from "@/lib/auth/require-user";
import { approvalService, serializeSafePendingAction } from "@/lib/agent/approval/approval-service";
import { withApiHandler } from "@/lib/api/error-handler";
import { apiSuccess } from "@/lib/api/responses";
import { ApiError } from "@/lib/api/api-error";

export const GET = withApiHandler(async (req: Request, context: unknown) => {
  const user = await requireInteractiveUser(req, { requireSameOrigin: false });
  const { params } = context as { params: Promise<{ id: string }> };
  const { id } = await params;

  const action = await approvalService.getAction(user.id, id);
  if (!action) {
    throw ApiError.notFound("Pending action not found or unauthorized.");
  }

  return apiSuccess({
    action: serializeSafePendingAction(action),
  });
});
