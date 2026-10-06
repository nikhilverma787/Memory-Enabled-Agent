import { requireUser } from "@/lib/auth/require-user";
import { sessionService } from "@/lib/modules/sessions/session.service";
import { updateSessionSchema } from "@/lib/validation/session";
import { withApiHandler, RouteContext } from "@/lib/api/error-handler";
import { apiSuccess } from "@/lib/api/responses";

type SessionParams = { sessionId: string };

export const GET = withApiHandler<SessionParams>(
  async (req: Request, context: RouteContext<SessionParams>) => {
    const user = await requireUser(req);
    const { sessionId } = await context.params;

    const result = await sessionService.getSession(user.id, sessionId);
    return apiSuccess(result);
  }
);

export const PATCH = withApiHandler<SessionParams>(
  async (req: Request, context: RouteContext<SessionParams>) => {
    const user = await requireUser(req);
    const { sessionId } = await context.params;

    const body = await req.json();
    const parsed = updateSessionSchema.parse(body);

    const result = await sessionService.updateSession(user.id, sessionId, parsed);
    return apiSuccess(result);
  }
);

export const DELETE = withApiHandler<SessionParams>(
  async (req: Request, context: RouteContext<SessionParams>) => {
    const user = await requireUser(req);
    const { sessionId } = await context.params;

    const result = await sessionService.deleteSession(user.id, sessionId);
    return apiSuccess(result);
  }
);
