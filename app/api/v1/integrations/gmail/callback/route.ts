import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { requireUser } from "@/lib/auth/require-user";
import { gmailOAuth } from "@/lib/integrations/gmail/gmail-oauth";
import { withApiHandler } from "@/lib/api/error-handler";
import { apiSuccess } from "@/lib/api/responses";
import { ApiError } from "@/lib/api/api-error";

function readCookieFromHeader(cookieHeader: string | null, name: string): string | undefined {
  if (!cookieHeader) return undefined;
  for (const part of cookieHeader.split(";")) {
    const [k, ...rest] = part.trim().split("=");
    if (k === name) return decodeURIComponent(rest.join("="));
  }
  return undefined;
}

export const GET = withApiHandler(async (req: Request) => {
  const user = await requireUser(req);
  const url = new URL(req.url);
  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");

  if (!code || !state) {
    throw ApiError.badRequest(
      "Missing required query parameters: 'code' and 'state' are required."
    );
  }

  let cookieNonce = readCookieFromHeader(req.headers.get("cookie"), "gmail_oauth_nonce");
  if (!cookieNonce) {
    try {
      const cookieStore = await cookies();
      cookieNonce = cookieStore.get("gmail_oauth_nonce")?.value;
    } catch {
      // Cookies unavailable outside Next request context
    }
  }

  if (!cookieNonce) {
    throw ApiError.forbidden("Missing OAuth browser session nonce cookie");
  }

  const result = await gmailOAuth.exchangeCodeForTokens(code, state, {
    expectedUserId: user.id,
    expectedNonce: cookieNonce,
  });

  // If OAuth completed via web browser, redirect back to Settings page
  const acceptHeader = req.headers.get("accept") || "";
  const secFetchMode = req.headers.get("sec-fetch-mode") || "";
  if (acceptHeader.includes("text/html") || secFetchMode === "navigate") {
    const frontendUrl = process.env.NEXT_PUBLIC_APP_URL || "http://localhost:3001";
    const redirectRes = NextResponse.redirect(
      `${frontendUrl}/settings/account?gmail_connected=true`
    );
    redirectRes.cookies.delete("gmail_oauth_nonce");
    return redirectRes;
  }

  const response = apiSuccess({
    connected: true,
    email: result.email,
    message: "Gmail account successfully connected.",
  });
  response.cookies.delete("gmail_oauth_nonce");
  return response;
});
