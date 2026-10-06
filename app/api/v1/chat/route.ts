import { requireUser } from "@/lib/auth/require-user";
import { chatRequestSchema } from "@/lib/validation/chat";
import { chatService } from "@/lib/modules/chat/chat.service";
import { withApiHandler } from "@/lib/api/error-handler";
import { apiSuccess } from "@/lib/api/responses";
import { enforceRateLimit } from "@/lib/security/rate-limiter";

export const POST = withApiHandler(async (req: Request) => {
  const user = await requireUser(req);

  // Shared Postgres-backed rate limit guardrail (15 turns/minute per authenticated user)
  await enforceRateLimit(
    `chat:${user.id}`,
    { maxRequests: 15, windowMs: 60000 },
    "Too many chat requests. Please slow down."
  );

  const body = await req.json();
  const parsed = chatRequestSchema.parse(body);

  const result = await chatService.processChatTurn({
    userId: user.id,
    sessionId: parsed.sessionId,
    clientTurnId: parsed.clientTurnId,
    message: parsed.message,
  });

  return apiSuccess(result, 200);
});
