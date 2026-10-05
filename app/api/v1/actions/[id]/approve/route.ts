import { requireUser } from "@/lib/auth/require-user";
import { approvalService } from "@/lib/agent/approval/approval-service";
import { withApiHandler } from "@/lib/api/error-handler";
import { apiSuccess } from "@/lib/api/responses";

export const POST = withApiHandler(async (req: Request, context: unknown) => {
  const user = await requireUser(req);
  const { params } = context as { params: Promise<{ id: string }> };
  const { id } = await params;

  let contentHash: string | undefined;
  try {
    const body = (await req.json()) as { contentHash?: string };
    contentHash = body?.contentHash;
  } catch {
    // Body is optional
  }

  const result = await approvalService.approveAndExecuteAction(user.id, id, contentHash);
  return apiSuccess(result, 200);
});
