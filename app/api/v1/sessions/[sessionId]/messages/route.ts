import { requireUser } from "@/lib/auth/require-user";
import { sessionService } from "@/lib/modules/sessions/session.service";
import { withApiHandler, RouteContext } from "@/lib/api/error-handler";
import { apiSuccess } from "@/lib/api/responses";

type SessionParams = { sessionId: string };

export const GET = withApiHandler<SessionParams>(
  async (req: Request, context: RouteContext<SessionParams>) => {
    const user = await requireUser(req);
    const { sessionId } = await context.params;

    const url = new URL(req.url);
    const limit = parseInt(url.searchParams.get("limit") || "50", 10);
    const offset = parseInt(url.searchParams.get("offset") || "0", 10);
    const order = url.searchParams.get("order")?.toLowerCase() === "desc" ? "desc" : "asc";

    const result = await sessionService.getSessionMessages(
      user.id,
      sessionId,
      limit,
      offset,
      order
    );
    return apiSuccess(result);
  }
);
