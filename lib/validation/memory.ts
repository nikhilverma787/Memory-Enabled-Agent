import { z } from "zod";

export const memoryCategorySchema = z.enum(["global", "contextual"]);
export const memoryStatusSchema = z.enum(["active", "superseded", "deleted"]);

export const createMemorySchema = z.object({
  content: z.string().trim().min(1, "Memory content cannot be empty").max(2000),
  key: z.string().trim().max(128).nullable().optional(),
  category: memoryCategorySchema.default("global"),
  sourceSessionId: z.string().uuid().optional(),
  supersede: z.boolean().optional(),
});

export const updateMemorySchema = z
  .object({
    content: z.string().trim().min(1).max(2000).optional(),
    key: z.string().trim().max(128).nullable().optional(),
    category: memoryCategorySchema.optional(),
    status: memoryStatusSchema.optional(),
    supersede: z.boolean().optional(),
  })
  .refine(
    (data) =>
      data.content !== undefined ||
      data.key !== undefined ||
      data.category !== undefined ||
      data.status !== undefined ||
      data.supersede !== undefined,
    {
      message: "At least one field (content, key, category, status, or supersede) must be provided",
    }
  );

export type CreateMemoryInput = z.infer<typeof createMemorySchema>;
export type UpdateMemoryInput = z.infer<typeof updateMemorySchema>;
