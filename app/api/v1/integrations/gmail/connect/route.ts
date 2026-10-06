import { requireUser } from "@/lib/auth/require-user";
import { gmailOAuth } from "@/lib/integrations/gmail/gmail-oauth";
import { withApiHandler } from "@/lib/api/error-handler";
import { apiSuccess } from "@/lib/api/responses";

export const GET = withApiHandler(async (req: Request) => {
  const user = await requireUser(req);
  const { url, nonce } = await gmailOAuth.createAuthorizationUrl(user.id);

  const response = apiSuccess({ url });
  response.cookies.set("gmail_oauth_nonce", nonce, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    maxAge: 600,
    path: "/",
  });
  return response;
});
