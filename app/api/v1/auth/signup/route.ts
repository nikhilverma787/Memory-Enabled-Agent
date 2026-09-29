import { signupSchema } from "@/lib/validation/auth";
import { authService } from "@/lib/modules/auth/auth.service";
import { withApiHandler } from "@/lib/api/error-handler";
import { apiSuccess } from "@/lib/api/responses";

export const POST = withApiHandler(async (req: Request) => {
  const body = await req.json();
  const parsed = signupSchema.parse(body);

  const result = await authService.signup(parsed);
  const response = apiSuccess(result, 201);

  response.cookies.set("session_token", result.sessionToken, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    maxAge: 7 * 86400,
    path: "/",
  });

  return response;
});
