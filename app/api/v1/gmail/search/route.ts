import { requireUser } from "@/lib/auth/require-user";
import { gmailService } from "@/lib/integrations/gmail/gmail-service";
import { withApiHandler } from "@/lib/api/error-handler";
import { apiSuccess } from "@/lib/api/responses";

export const POST = withApiHandler(async (req: Request) => {
  const user = await requireUser(req);
  const body = await req.json().catch(() => ({}));
  const result = await gmailService.searchEmails(user.id, body);
  return apiSuccess(result);
});
