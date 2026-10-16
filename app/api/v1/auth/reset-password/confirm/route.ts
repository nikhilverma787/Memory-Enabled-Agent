import { confirmResetPasswordSchema } from "@/lib/validation/auth";
import { authService } from "@/lib/modules/auth/auth.service";
import { withApiHandler } from "@/lib/api/error-handler";
import { apiSuccess } from "@/lib/api/responses";
import { enforceRateLimit, getClientIp } from "@/lib/security/rate-limiter";

export const POST = withApiHandler(async (req: Request) => {
  const clientIp = getClientIp(req);
  await enforceRateLimit(
    `auth:reset-password-confirm:${clientIp}`,
    { maxRequests: 5, windowMs: 60000 },
    "Too many password reset confirmation attempts. Please wait before trying again."
  );

  const body = await req.json();
  const parsed = confirmResetPasswordSchema.parse(body);

  const result = await authService.confirmPasswordReset(parsed);
  return apiSuccess(result);
});
