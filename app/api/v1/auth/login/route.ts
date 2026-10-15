import { loginSchema } from "@/lib/validation/auth";
import { authService } from "@/lib/modules/auth/auth.service";
import { withApiHandler } from "@/lib/api/error-handler";
import { apiSuccess } from "@/lib/api/responses";
import { enforceRateLimit, getClientIp } from "@/lib/security/rate-limiter";
import { logger } from "@/lib/observability/logger";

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
  // IP-independent account lockout guard against distributed / header-rotated credential stuffing
  await enforceRateLimit(
    `auth:login:account:${normalizedEmail}`,
    { maxRequests: 20, windowMs: 3600000 },
    "Too many login attempts for this account. Please try again later."
  );

  let result;
  try {
    result = await authService.login(parsed);
  } catch (err) {
    logger.warn("Login attempt failed", { email: normalizedEmail, clientIp });
    throw err;
  }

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
