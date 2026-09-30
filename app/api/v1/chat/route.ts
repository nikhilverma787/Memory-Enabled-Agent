import { requireUser } from "@/lib/auth/require-user";
import { chatRequestSchema } from "@/lib/validation/chat";
import { chatService } from "@/lib/modules/chat/chat.service";
import { withApiHandler } from "@/lib/api/error-handler";
import { apiSuccess } from "@/lib/api/responses";
import { rateLimiter } from "@/lib/security/rate-limiter";
import { ApiError } from "@/lib/api/api-error";

export const POST = withApiHandler(async (req: Request) => {
  const user = await requireUser(req);

  // Rate limit abuse guardrail (60 turns/minute per authenticated user)
  const rate = rateLimiter.check(`chat:${user.id}`, { maxRequests: 60, windowMs: 60000 });
  if (!rate.allowed) {
    throw ApiError.rateLimit("Too many chat requests. Please slow down.");
  }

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
