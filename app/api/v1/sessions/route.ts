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

  try {
    const body = await req.json();
    const parsed = createSessionSchema.safeParse(body);
    if (parsed.success && parsed.data.title) {
      title = parsed.data.title;
    }
  } catch {
    // Body is optional
  }

  const result = await sessionService.createSession(user.id, title);
  return apiSuccess(result, 201);
});
