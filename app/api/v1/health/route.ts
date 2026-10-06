import { query } from "@/lib/db/client";
import { withApiHandler } from "@/lib/api/error-handler";
import { apiSuccess } from "@/lib/api/responses";

/**
 * Unauthenticated liveness & readiness probe.
 * Deliberately exposes only service liveness without provider, model, or tool inventory.
 * Detailed configuration diagnostics live at GET /api/v1/admin/diagnostics (authenticated).
 */
export const GET = withApiHandler(async (_req: Request) => {
  await query("SELECT 1");

  return apiSuccess({
    status: "healthy",
    ready: true,
    version: "v1",
    timestamp: new Date().toISOString(),
  });
});
