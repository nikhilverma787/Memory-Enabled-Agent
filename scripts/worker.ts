import dotenv from "dotenv";
dotenv.config({ path: ".env.local" });
dotenv.config();

import { backgroundWorker } from "@/lib/jobs/worker";
import { closeDbPool } from "@/lib/db/client";
import { logger } from "@/lib/observability/logger";
import { verifyEmbeddingDimensionsMatchSchema } from "@/lib/retrieval/embeddings";

const POLL_INTERVAL_MS = parseInt(process.env.WORKER_POLL_INTERVAL_MS || "2000", 10);
const BATCH_SIZE = parseInt(process.env.WORKER_BATCH_SIZE || "10", 10);

let shuttingDown = false;

async function main(): Promise<void> {
  logger.info("Starting Conversation AI background worker", {
    pollIntervalMs: POLL_INTERVAL_MS,
    batchSize: BATCH_SIZE,
  });

  await verifyEmbeddingDimensionsMatchSchema();

  const handleShutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info("Worker received shutdown signal, draining...", { signal });
    await closeDbPool();
    process.exit(0);
  };

  process.on("SIGINT", () => void handleShutdown("SIGINT"));
  process.on("SIGTERM", () => void handleShutdown("SIGTERM"));

  while (!shuttingDown) {
    try {
      const result = await backgroundWorker.processPendingJobs(BATCH_SIZE);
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
