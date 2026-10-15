import dotenv from "dotenv";
dotenv.config({ path: ".env.local" });
dotenv.config();

import { backgroundWorker } from "@/lib/jobs/worker";
import { closeDbPool, query } from "@/lib/db/client";
import { logger } from "@/lib/observability/logger";
import { verifyEmbeddingDimensionsMatchSchema } from "@/lib/retrieval/embeddings";
import { PostgresCheckpointSaver } from "@/lib/agent/graph/checkpoint";

const POLL_INTERVAL_MS = parseInt(process.env.WORKER_POLL_INTERVAL_MS || "2000", 10);
const BATCH_SIZE = parseInt(process.env.WORKER_BATCH_SIZE || "10", 10);

let shuttingDown = false;

async function main(): Promise<void> {
  logger.info("Starting Conversation AI background worker", {
    pollIntervalMs: POLL_INTERVAL_MS,
    batchSize: BATCH_SIZE,
  });

  await verifyEmbeddingDimensionsMatchSchema();

  const checkpointSaver = new PostgresCheckpointSaver();
  let lastPruneAt = 0;
  const PRUNE_INTERVAL_MS = 60 * 60 * 1000;

  let activeBatch: Promise<unknown> | null = null;

  const handleShutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info("Worker received shutdown signal, waiting for in-flight batch to drain...", {
      signal,
    });
    if (activeBatch) {
      await Promise.race([
        activeBatch.catch(() => {}),
        new Promise((resolve) => setTimeout(resolve, 30000)),
      ]);
    }
    await closeDbPool();
    process.exit(0);
  };

  process.on("SIGINT", () => void handleShutdown("SIGINT"));
  process.on("SIGTERM", () => void handleShutdown("SIGTERM"));

  while (!shuttingDown) {
    try {
      const now = Date.now();
      if (now - lastPruneAt >= PRUNE_INTERVAL_MS) {
        lastPruneAt = now;
        const prunedCheckpoints = await checkpointSaver.pruneExpiredCheckpoints(7);
        await query(`DELETE FROM public.oauth_states WHERE expires_at < now()`);
        await query(`DELETE FROM public.revoked_tokens WHERE expires_at < now()`);
        await query(`DELETE FROM public.rate_limit_buckets WHERE reset_at < now() - interval '1 hour'`);
        if (prunedCheckpoints > 0) {
          logger.info("Pruned expired LangGraph checkpoints", { prunedCheckpoints });
        }
      }

      const batchPromise = backgroundWorker.processPendingJobs(BATCH_SIZE);
      activeBatch = batchPromise;
      const result = await batchPromise;
      activeBatch = null;
      if (result.processed > 0) {
        logger.info("Worker processed batch", { ...result });
      }
      // If a full batch was processed, poll immediately for remaining backlog
      const delay = result.processed >= BATCH_SIZE ? 100 : POLL_INTERVAL_MS;
      await new Promise((resolve) => setTimeout(resolve, delay));
    } catch (err) {
      logger.error("Worker loop iteration failed", { error: String(err) });
      await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
    }
  }
}

void main();
