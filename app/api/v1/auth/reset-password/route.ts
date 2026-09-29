import { resetPasswordSchema } from "@/lib/validation/auth";
import { authService } from "@/lib/modules/auth/auth.service";
import { withApiHandler } from "@/lib/api/error-handler";
import { apiSuccess } from "@/lib/api/responses";

export const POST = withApiHandler(async (req: Request) => {
  const body = await req.json();
  const parsed = resetPasswordSchema.parse(body);

  const result = await authService.resetPassword(parsed);
  return apiSuccess(result);
});
