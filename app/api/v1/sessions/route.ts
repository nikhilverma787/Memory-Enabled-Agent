import { requireUser } from "@/lib/auth/require-user";
import { sessionService } from "@/lib/modules/sessions/session.service";
import { createSessionSchema } from "@/lib/validation/session";
import { withApiHandler } from "@/lib/api/error-handler";
import { apiSuccess } from "@/lib/api/responses";

export const GET = withApiHandler(async (req: Request) => {
  const user = await requireUser(req);
  const url = new URL(req.url);
  const limit = parseInt(url.searchParams.get("limit") || "50", 10);
  const offset = parseInt(url.searchParams.get("offset") || "0", 10);

  const result = await sessionService.listSessions(user.id, limit, offset);
  return apiSuccess(result);
});

export const POST = withApiHandler(async (req: Request) => {
  const user = await requireUser(req);
  let title = "New chat";
  let initialMessage: { message: string; clientTurnId?: string } | undefined;

  try {
    const body = await req.json();
    const parsed = createSessionSchema.safeParse(body);
    if (parsed.success) {
      if (parsed.data.title) {
        title = parsed.data.title;
      }
      if (parsed.data.initialMessage) {
        initialMessage = parsed.data.initialMessage;
      }
    }
  } catch {
    // Body is optional
  }

  const result = await sessionService.createSessionWithInitialTurn(user.id, title, initialMessage);
  return apiSuccess(result, 201);
});
