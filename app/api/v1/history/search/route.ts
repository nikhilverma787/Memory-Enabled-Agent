import { z } from "zod";
import { requireUser } from "@/lib/auth/require-user";
import { historyService } from "@/lib/modules/history/history.service";
import { withApiHandler } from "@/lib/api/error-handler";
import { apiSuccess } from "@/lib/api/responses";

import { enforceRateLimit } from "@/lib/security/rate-limiter";

const historySearchSchema = z.object({
  query: z.string().trim().min(1, "Search query cannot be empty").max(500),
  sessionId: z.string().uuid().optional(),
  limit: z.coerce.number().min(1).max(20).optional().default(5),
});

export const GET = withApiHandler(async (req: Request) => {
  const user = await requireUser(req);
  await enforceRateLimit(`history:${user.id}`, { maxRequests: 30, windowMs: 60000 });
  const url = new URL(req.url);

  const parsed = historySearchSchema.parse({
    query: url.searchParams.get("query") || "",
    sessionId: url.searchParams.get("sessionId") || undefined,
    limit: url.searchParams.get("limit") || "5",
  });

  const result = await historyService.searchHistory(user.id, parsed);
  return apiSuccess(result);
});

export const POST = withApiHandler(async (req: Request) => {
  const user = await requireUser(req);
  await enforceRateLimit(`history:${user.id}`, { maxRequests: 30, windowMs: 60000 });
  const body = await req.json();
  const parsed = historySearchSchema.parse(body);

  const result = await historyService.searchHistory(user.id, parsed);
  return apiSuccess(result);
});
