import { requireUser } from "@/lib/auth/require-user";
import { gmailService } from "@/lib/integrations/gmail/gmail-service";
import { withApiHandler } from "@/lib/api/error-handler";
import { apiSuccess } from "@/lib/api/responses";

export const GET = withApiHandler(async (req: Request, context: unknown) => {
  const user = await requireUser(req);
  const { params } = context as { params: Promise<{ id: string }> };
  const { id } = await params;

  const email = await gmailService.getEmail(user.id, id);
  return apiSuccess({ message: email });
});
