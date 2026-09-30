import { z } from "zod";
import { requireUser } from "@/lib/auth/require-user";
import { chatService } from "@/lib/modules/chat/chat.service";
import { withApiHandler } from "@/lib/api/error-handler";
import { apiSuccess } from "@/lib/api/responses";

const contextRequestSchema = z.object({
  message: z.string().trim().min(1, "Message cannot be empty").max(4000),
  sessionId: z.string().uuid().optional(),
});

export const POST = withApiHandler(async (req: Request) => {
  const user = await requireUser(req);
  const body = await req.json();
  const parsed = contextRequestSchema.parse(body);

  const result = await chatService.getConversationContext({
    userId: user.id,
    sessionId: parsed.sessionId,
    message: parsed.message,
  });

  return apiSuccess(result, 200);
});
