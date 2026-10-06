import { z } from "zod";

export const chatRequestSchema = z.object({
  sessionId: z.string().uuid("Invalid session ID format"),
  clientTurnId: z
    .string()
    .min(1)
    .max(128)
    .optional()
    .default(() => crypto.randomUUID()),
  message: z
    .string()
    .trim()
    .min(1, "Message cannot be empty")
    .max(20000, "Message exceeds 20,000 characters"),
});

export type ChatRequest = z.infer<typeof chatRequestSchema>;
