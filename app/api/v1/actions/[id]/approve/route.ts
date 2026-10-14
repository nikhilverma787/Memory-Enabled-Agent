import { requireInteractiveUser } from "@/lib/auth/require-user";
import { approvalService } from "@/lib/agent/approval/approval-service";
import { withApiHandler } from "@/lib/api/error-handler";
import { apiSuccess } from "@/lib/api/responses";
import { ApiError } from "@/lib/api/api-error";

export const POST = withApiHandler(async (req: Request, context: unknown) => {
  const user = await requireInteractiveUser(req);
  const { params } = context as { params: Promise<{ id: string }> };
  const { id } = await params;

  let contentHash: string | undefined;
  try {
    const body = (await req.json()) as { contentHash?: string };
    contentHash = typeof body?.contentHash === "string" ? body.contentHash.trim() : undefined;
  } catch {
    throw ApiError.badRequest(
      "Invalid JSON body; contentHash is required for approval confirmation"
    );
  }

  if (!contentHash) {
    throw ApiError.badRequest("contentHash is required for approval confirmation");
  }

  const result = await approvalService.approveAndExecuteAction(user.id, id, contentHash);
  return apiSuccess(result, 200);
});
