import { z } from "zod";

export const createSessionSchema = z.object({
  title: z.string().trim().min(1).max(255).optional().default("New chat"),
  initialMessage: z
    .object({
      message: z.string().trim().min(1).max(32000),
      clientTurnId: z.string().trim().max(128).optional(),
    })
    .optional(),
});

export const updateSessionSchema = z
  .object({
    title: z.string().trim().min(1).max(255).optional(),
    status: z.enum(["active", "archived"]).optional(),
  })
  .refine((data) => data.title !== undefined || data.status !== undefined, {
    message: "At least one field (title or status) must be provided",
  });

export type CreateSessionInput = z.infer<typeof createSessionSchema>;
export type UpdateSessionInput = z.infer<typeof updateSessionSchema>;
