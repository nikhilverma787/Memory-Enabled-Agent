import { cookies } from "next/headers";
import { requireInteractiveUser, requireUser } from "@/lib/auth/require-user";
import { authService } from "@/lib/modules/auth/auth.service";
import { withApiHandler } from "@/lib/api/error-handler";
import { apiSuccess } from "@/lib/api/responses";

export const GET = withApiHandler(async (req: Request) => {
  const user = await requireUser(req);
  const result = await authService.getMe(user.id);
  return apiSuccess(result);
});

export const DELETE = withApiHandler(async (req: Request) => {
  const user = await requireInteractiveUser(req);

  let sessionToken: string | null = null;
  const cookieHeader = req.headers.get("cookie");
  if (cookieHeader) {
    for (const pair of cookieHeader.split(";")) {
      const idx = pair.indexOf("=");
      if (idx > 0) {
        const name = pair.slice(0, idx).trim();
        const val = pair.slice(idx + 1).trim();
        if ((name === "session_token" || name === "sb-access-token") && val) {
          sessionToken = decodeURIComponent(val);
          break;
        }
      }
    }
  }
  if (!sessionToken) {
    try {
      const cookieStore = await cookies();
      sessionToken =
        cookieStore.get("session_token")?.value ||
        cookieStore.get("sb-access-token")?.value ||
        null;
    } catch {
      // Cookies unavailable outside Next context
    }
  }

  const result = await authService.deleteAccount(user.id, sessionToken);
  const response = apiSuccess(result, 200);
  response.cookies.delete("session_token");
  response.cookies.delete("sb-access-token");
  return response;
});
