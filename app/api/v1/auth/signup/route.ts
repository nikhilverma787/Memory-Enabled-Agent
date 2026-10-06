import { signupSchema } from "@/lib/validation/auth";
import { authService } from "@/lib/modules/auth/auth.service";
import { withApiHandler } from "@/lib/api/error-handler";
import { apiSuccess } from "@/lib/api/responses";
import { enforceRateLimit, getClientIp } from "@/lib/security/rate-limiter";

export const POST = withApiHandler(async (req: Request) => {
  const clientIp = getClientIp(req);
  await enforceRateLimit(
    `auth:signup:${clientIp}`,
    { maxRequests: 5, windowMs: 60000 },
    "Too many signup attempts. Please wait before trying again."
  );

  const body = await req.json();
  const parsed = signupSchema.parse(body);

  const result = await authService.signup(parsed);

  const url = new URL(req.url);
  const includeTokenInBody =
    url.searchParams.get("mode") === "token" || req.headers.get("x-auth-mode") === "token";

  const payload = includeTokenInBody ? result : { user: result.user };
  const response = apiSuccess(payload, 201);

  response.cookies.set("session_token", result.sessionToken, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    maxAge: 7 * 86400,
    path: "/",
  });

  return response;
});
