import { requireUser } from "@/lib/auth/require-user";
import { memoryService } from "@/lib/modules/memories/memory.service";
import { updateMemorySchema } from "@/lib/validation/memory";
import { withApiHandler, RouteContext } from "@/lib/api/error-handler";
import { apiSuccess } from "@/lib/api/responses";

type MemoryParams = { memoryId: string };

export const PATCH = withApiHandler<MemoryParams>(
  async (req: Request, context: RouteContext<MemoryParams>) => {
    const user = await requireUser(req);
    const { memoryId } = await context.params;
    const url = new URL(req.url);

    const body = await req.json();
    const parsed = updateMemorySchema.parse(body);
    const supersedeQueryParam = url.searchParams.get("supersede") === "true";

    const result = await memoryService.updateMemory(user.id, memoryId, parsed, supersedeQueryParam);
    return apiSuccess(result);
  }
);

export const DELETE = withApiHandler<MemoryParams>(
  async (req: Request, context: RouteContext<MemoryParams>) => {
    const user = await requireUser(req);
    const { memoryId } = await context.params;

    const result = await memoryService.deleteMemory(user.id, memoryId);
    return apiSuccess(result);
  }
);
