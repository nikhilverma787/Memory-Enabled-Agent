import { requireUser } from "@/lib/auth/require-user";
import { gmailOAuth } from "@/lib/integrations/gmail/gmail-oauth";
import { withApiHandler } from "@/lib/api/error-handler";
import { apiSuccess } from "@/lib/api/responses";

export const DELETE = withApiHandler(async (req: Request) => {
  const user = await requireUser(req);
  const success = await gmailOAuth.disconnectGmail(user.id);
  return apiSuccess({ success, disconnected: true, message: "Gmail account disconnected." });
});
