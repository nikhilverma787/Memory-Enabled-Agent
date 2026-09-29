import { requireUser } from "@/lib/auth/require-user";
import { memoryService } from "@/lib/modules/memories/memory.service";
import { createMemorySchema } from "@/lib/validation/memory";
import { MemoryCategory, MemoryStatus } from "@/lib/db/queries/memories";
import { withApiHandler } from "@/lib/api/error-handler";
import { apiSuccess } from "@/lib/api/responses";

export const GET = withApiHandler(async (req: Request) => {
  const user = await requireUser(req);
  const url = new URL(req.url);

  const status = (url.searchParams.get("status") as MemoryStatus) || "active";
  const categoryParam = url.searchParams.get("category");
  const category: MemoryCategory | undefined =
    categoryParam === "global" || categoryParam === "contextual"
      ? (categoryParam as MemoryCategory)
      : undefined;

  const key = url.searchParams.get("key") || undefined;

  const result = await memoryService.listMemories(user.id, {
    status,
    category,
    key,
  });

  return apiSuccess(result);
});

export const POST = withApiHandler(async (req: Request) => {
  const user = await requireUser(req);
  const body = await req.json();
  const parsed = createMemorySchema.parse(body);

  const url = new URL(req.url);
  const supersedeQueryParam = url.searchParams.get("supersede") === "true";

  const result = await memoryService.createMemory(user.id, parsed, supersedeQueryParam);
  const statusCode = result.superseded ? 200 : 201;

  return apiSuccess(result, statusCode);
});
