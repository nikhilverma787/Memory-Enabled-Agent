import { requireUser } from "@/lib/auth/require-user";
import { gmailOAuth } from "@/lib/integrations/gmail/gmail-oauth";
import { withApiHandler } from "@/lib/api/error-handler";
import { apiSuccess } from "@/lib/api/responses";

export const GET = withApiHandler(async (req: Request) => {
  const user = await requireUser(req);
  const authUrl = gmailOAuth.getAuthorizationUrl(user.id);
  return apiSuccess({ url: authUrl });
});
