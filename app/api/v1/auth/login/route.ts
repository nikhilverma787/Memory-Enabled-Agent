import { loginSchema } from "@/lib/validation/auth";
import { authService } from "@/lib/modules/auth/auth.service";
import { withApiHandler } from "@/lib/api/error-handler";
import { apiSuccess } from "@/lib/api/responses";
import { enforceRateLimit, getClientIp } from "@/lib/security/rate-limiter";

export const POST = withApiHandler(async (req: Request) => {
  const body = await req.json();
  const parsed = loginSchema.parse(body);

  const clientIp = getClientIp(req);
  const normalizedEmail = parsed.email.toLowerCase().trim();
  await enforceRateLimit(
    `auth:login:${clientIp}:${normalizedEmail}`,
    { maxRequests: 5, windowMs: 60000 },
    "Too many login attempts. Please wait before trying again."
  );

  const result = await authService.login(parsed);

  const url = new URL(req.url);
  const includeTokenInBody =
    url.searchParams.get("mode") === "token" || req.headers.get("x-auth-mode") === "token";

  const payload = includeTokenInBody ? result : { user: result.user };
  const response = apiSuccess(payload, 200);

  response.cookies.set("session_token", result.sessionToken, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    maxAge: 7 * 86400,
    path: "/",
  });

  return response;
});
