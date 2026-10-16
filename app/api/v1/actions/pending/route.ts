import { requireInteractiveUser } from "@/lib/auth/require-user";
import { approvalService, serializeSafePendingAction } from "@/lib/agent/approval/approval-service";
import { withApiHandler } from "@/lib/api/error-handler";
import { apiSuccess } from "@/lib/api/responses";

export const GET = withApiHandler(async (req: Request) => {
  const user = await requireInteractiveUser(req, { requireSameOrigin: false });
  const actions = await approvalService.listPendingActions(user.id);
  return apiSuccess({
    count: actions.length,
    actions: actions.map(serializeSafePendingAction),
  });
});
