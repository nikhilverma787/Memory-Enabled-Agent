import { withApiHandler } from "@/lib/api/error-handler";
import { apiSuccess } from "@/lib/api/responses";

export const POST = withApiHandler(async () => {
  const response = apiSuccess({ success: true, message: "Logged out successfully" }, 200);
  response.cookies.delete("session_token");
  response.cookies.delete("sb-access-token");
  return response;
});
