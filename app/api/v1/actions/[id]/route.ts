import { requireUser } from "@/lib/auth/require-user";
import { approvalService } from "@/lib/agent/approval/approval-service";
import { withApiHandler } from "@/lib/api/error-handler";
import { apiSuccess } from "@/lib/api/responses";
import { ApiError } from "@/lib/api/api-error";

export const GET = withApiHandler(async (req: Request, context: unknown) => {
  const user = await requireUser(req);
  const { params } = context as { params: Promise<{ id: string }> };
  const { id } = await params;

  const action = await approvalService.getAction(user.id, id);
  if (!action) {
    throw ApiError.notFound("Pending action not found or unauthorized.");
  }

  return apiSuccess({
    action: {
      ...action,
      userId: action.user_id,
      sessionId: action.session_id,
      actionType: action.action_type,
      contentHash: action.content_hash,
      executionResult: action.execution_result,
      errorMessage: action.error_message,
      expiresAt: action.expires_at,
      approvedAt: action.approved_at,
      executedAt: action.executed_at,
      createdAt: action.created_at,
      updatedAt: action.updated_at,
    },
  });
});
