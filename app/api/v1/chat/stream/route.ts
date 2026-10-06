import { requireUser } from "@/lib/auth/require-user";
import { chatRequestSchema } from "@/lib/validation/chat";
import { executeChatTurn } from "@/lib/chat/orchestrator";
import { withApiHandler } from "@/lib/api/error-handler";
import { enforceRateLimit } from "@/lib/security/rate-limiter";
import { ApiError } from "@/lib/api/api-error";
import { ProviderError } from "@/lib/llm/errors";
import { logger } from "@/lib/observability/logger";

export const dynamic = "force-dynamic";

export const POST = withApiHandler(async (req: Request) => {
  const user = await requireUser(req);

  await enforceRateLimit(
    `chat:${user.id}`,
    { maxRequests: 15, windowMs: 60000 },
    "Too many chat requests. Please slow down."
  );

  const body = await req.json();
  const parsed = chatRequestSchema.parse(body);

  const encoder = new TextEncoder();

  const stream = new ReadableStream({
    async start(controller) {
      const sendSse = (event: string, data: unknown) => {
        controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
      };

      try {
        const result = await executeChatTurn({
          userId: user.id,
          sessionId: parsed.sessionId,
          clientTurnId: parsed.clientTurnId,
          message: parsed.message,
          onEvent: (ev) => {
            sendSse(ev.type, ev);
          },
        });

        sendSse("done", result);
      } catch (err: unknown) {
        logger.error("SSE streaming chat turn failed", {
          userId: user.id,
          sessionId: parsed.sessionId,
          clientTurnId: parsed.clientTurnId,
          error: err instanceof Error ? err.message : String(err),
        });
        if (err instanceof ApiError) {
          sendSse("error", { code: err.code, message: err.message, status: err.statusCode });
        } else if (err instanceof ProviderError) {
          sendSse("error", {
            code: err.code || "PROVIDER_ERROR",
            message: "AI model service is currently unavailable. Your message has been saved.",
            status: 502,
          });
        } else {
          sendSse("error", {
            code: "INTERNAL_ERROR",
            message: err instanceof Error ? err.message : "An unexpected error occurred",
            status: 500,
          });
        }
      } finally {
        controller.close();
      }
    },
  });

  return new Response(stream, {
    status: 200,
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  }) as unknown as import("next/server").NextResponse;
});
