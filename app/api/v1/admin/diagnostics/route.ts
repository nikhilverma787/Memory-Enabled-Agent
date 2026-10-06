import { query } from "@/lib/db/client";
import { getEnv } from "@/lib/env";
import { requireUser } from "@/lib/auth/require-user";
import { withApiHandler } from "@/lib/api/error-handler";
import { apiSuccess } from "@/lib/api/responses";
import { getToolRegistry } from "@/lib/agent/tools/registry";

export const GET = withApiHandler(async (req: Request) => {
  await requireUser(req);

  const start = Date.now();
  await query("SELECT 1");
  const dbLatency = Date.now() - start;

  let vectorStatus = "not_installed";
  try {
    const extRes = await query<{ extversion: string }>(
      "SELECT extversion FROM pg_extension WHERE extname = 'vector' LIMIT 1"
    );
    if (extRes.rowCount && extRes.rowCount > 0) {
      vectorStatus = `ready (v${extRes.rows[0].extversion})`;
    }
  } catch {
    vectorStatus = "check_failed";
  }

  const env = getEnv();
  const tools = getToolRegistry().listTools();

  return apiSuccess({
    status: "healthy",
    ready: true,
    version: "v1",
    timestamp: new Date().toISOString(),
    services: {
      database: {
        status: "connected",
        latencyMs: dbLatency,
        pgvector: vectorStatus,
      },
      llm: {
        provider: env.LLM_PROVIDER,
        model: env.LLM_MODEL,
      },
      embeddings: {
        provider: env.EMBEDDING_PROVIDER,
        model: env.EMBEDDING_MODEL,
        dimensions: env.EMBEDDING_DIMENSIONS,
      },
      agent: {
        status: "ready",
        toolsCount: tools.length,
        tools: tools.map((t) => t.name),
      },
    },
  });
});
