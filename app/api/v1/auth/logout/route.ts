import { cookies } from "next/headers";
import { withApiHandler } from "@/lib/api/error-handler";
import { apiSuccess } from "@/lib/api/responses";
import { revokeSessionToken } from "@/lib/auth/require-user";

export const POST = withApiHandler(async (req: Request) => {
  let token: string | null = null;
  const authHeader = req.headers.get("authorization");
  if (authHeader?.startsWith("Bearer ")) {
    token = authHeader.substring(7).trim();
  }
  if (!token) {
    try {
      const cookieStore = await cookies();
      token =
        cookieStore.get("session_token")?.value ||
        cookieStore.get("sb-access-token")?.value ||
        null;
    } catch {
      // Cookies unavailable outside Next request context
    }
  }

  if (token) {
    await revokeSessionToken(token).catch(() => {
      // Non-fatal if DB revocation fails or token is Supabase-issued
    });
  }

  const response = apiSuccess({ success: true, message: "Logged out successfully" }, 200);
  response.cookies.delete("session_token");
  response.cookies.delete("sb-access-token");
  return response;
});
