import { NextResponse } from "next/server";
import { gmailOAuth } from "@/lib/integrations/gmail/gmail-oauth";
import { withApiHandler } from "@/lib/api/error-handler";
import { apiSuccess } from "@/lib/api/responses";
import { ApiError } from "@/lib/api/api-error";

export const GET = withApiHandler(async (req: Request) => {
  const url = new URL(req.url);
  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");

  if (!code || !state) {
    throw ApiError.badRequest("Missing required query parameters: 'code' and 'state' are required.");
  }

  const result = await gmailOAuth.exchangeCodeForTokens(code, state);

  // If OAuth completed via web browser, redirect back to Settings page
  const acceptHeader = req.headers.get("accept") || "";
  const secFetchMode = req.headers.get("sec-fetch-mode") || "";
  if (acceptHeader.includes("text/html") || secFetchMode === "navigate") {
    const frontendUrl = process.env.NEXT_PUBLIC_APP_URL || "http://localhost:3001";
    return NextResponse.redirect(`${frontendUrl}/settings/account?gmail_connected=true`);
  }

  return apiSuccess({
    connected: true,
    email: result.email,
    message: "Gmail account successfully connected.",
  });
});
