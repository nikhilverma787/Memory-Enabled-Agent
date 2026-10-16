import { requireInteractiveUser } from "@/lib/auth/require-user";
import { approvalService } from "@/lib/agent/approval/approval-service";
import { withApiHandler } from "@/lib/api/error-handler";
import { apiSuccess } from "@/lib/api/responses";
import { ApiError } from "@/lib/api/api-error";

export const POST = withApiHandler(async (req: Request, context: unknown) => {
  const user = await requireInteractiveUser(req);
  const { params } = context as { params: Promise<{ id: string }> };
  const { id } = await params;

  let confirmed = false;
  let contentHash: string | undefined;
  let expectedPayload:
    { to?: string; subject?: string; body?: string; draftId?: string } | undefined;
  try {
    const body = (await req.json()) as {
      confirmed?: boolean;
      contentHash?: string;
      expectedPayload?: { to?: string; subject?: string; body?: string; draftId?: string };
    };
    confirmed = body?.confirmed === true;
    contentHash = typeof body?.contentHash === "string" ? body.contentHash.trim() : undefined;
    if (body?.expectedPayload && typeof body.expectedPayload === "object") {
      expectedPayload = {
        to: typeof body.expectedPayload.to === "string" ? body.expectedPayload.to : undefined,
        subject:
          typeof body.expectedPayload.subject === "string"
            ? body.expectedPayload.subject
            : undefined,
        body: typeof body.expectedPayload.body === "string" ? body.expectedPayload.body : undefined,
        draftId:
          typeof body.expectedPayload.draftId === "string"
            ? body.expectedPayload.draftId
            : undefined,
      };
    }
  } catch {
    throw ApiError.badRequest(
      "Invalid JSON body; explicit confirmation (confirmed: true) is required"
    );
  }

  if (!confirmed && !contentHash) {
    throw ApiError.badRequest("Explicit user confirmation (confirmed: true) is required");
  }

  const result = await approvalService.approveAndExecuteAction(user.id, id, {
    confirmed,
    providedHash: contentHash,
    expectedPayload,
  });
  return apiSuccess(result, 200);
});
