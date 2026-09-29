import { requireUser } from "@/lib/auth/require-user";
import { authService } from "@/lib/modules/auth/auth.service";
import { withApiHandler } from "@/lib/api/error-handler";
import { apiSuccess } from "@/lib/api/responses";

export const GET = withApiHandler(async (req: Request) => {
  const user = await requireUser(req);
  const result = await authService.getMe(user.id);
  return apiSuccess(result);
});
