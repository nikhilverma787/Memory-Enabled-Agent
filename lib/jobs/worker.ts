import {
  fetchAndLockJobs,
  markJobCompleted,
  markJobFailed,
  recoverStaleJobs,
  BackgroundJob,
} from "./queue";
import { query } from "@/lib/db/client";
import { getEmbeddingService } from "@/lib/retrieval/embeddings";
import { extractAndSaveMemoriesInline } from "@/lib/agent/memory-extractor";
import { logger } from "@/lib/observability/logger";

export interface ProcessResult {
  processed: number;
  succeeded: number;
  failed: number;
}

export class BackgroundWorker {
  private isRunning = false;

  async processJob(job: BackgroundJob): Promise<void> {
    const start = Date.now();
    logger.info("Starting background job execution", {
      jobId: job.id,
      jobType: job.job_type,
      userId: job.user_id,
    });

    switch (job.job_type) {
      case "turn_indexing": {
        const payload = job.payload as { turnId: string; content: string };
        if (!payload.turnId || !payload.content) {
          throw new Error("Missing turnId or content in turn_indexing payload");
        }

        const embeddingService = getEmbeddingService();
        const expectedDims = embeddingService.getDimensions();
        const vector = await embeddingService.generateEmbedding(payload.content);
        if (!vector || vector.length !== expectedDims) {
          throw new Error(
            "Embedding generation returned null or mismatched dimensions for turn_indexing"
          );
        }
        const vectorStr = `[${vector.join(",")}]`;
        await query(
          `UPDATE public.conversation_turns
           SET embedding = $2, embedding_vec = $3::vector, embedding_model = $4, status = 'completed', last_error = null, updated_at = now()
           WHERE id = $1`,
          [payload.turnId, vector, vectorStr, embeddingService.getModelName?.() || null]
        );
        break;
      }

      case "memory_indexing": {
        const payload = job.payload as { memoryId: string; content: string };
        if (!payload.memoryId || !payload.content) {
          throw new Error("Missing memoryId or content in memory_indexing payload");
        }

        const embeddingService = getEmbeddingService();
        const expectedDims = embeddingService.getDimensions();
        const vector = await embeddingService.generateEmbedding(payload.content);
        if (!vector || vector.length !== expectedDims) {
          throw new Error(
            "Embedding generation returned null or mismatched dimensions for memory_indexing"
          );
        }
        const vectorStr = `[${vector.join(",")}]`;
        await query(
          `UPDATE public.memories
           SET embedding = $2, embedding_vec = $3::vector, embedding_model = $4, updated_at = now()
           WHERE id = $1`,
          [payload.memoryId, vector, vectorStr, embeddingService.getModelName?.() || null]
        );
        break;
      }

      case "memory_extraction": {
        const payload = job.payload as {
          sessionId: string;
          userMessage: string;
          assistantMessage: string;
        };

        if (!payload.userMessage) {
          throw new Error("Missing userMessage in memory_extraction payload");
        }

        // Authoritative background memory extraction; errors propagate to markJobFailed for backoff retries
        await extractAndSaveMemoriesInline({
          userId: job.user_id,
          sessionId: payload.sessionId,
          userMessage: payload.userMessage,
          assistantMessage: payload.assistantMessage,
          throwOnError: true,
        });
        break;
      }

      default:
        throw new Error(`Unknown job type: ${(job as BackgroundJob).job_type}`);
    }

    logger.info("Completed background job execution", {
      jobId: job.id,
      jobType: job.job_type,
      durationMs: Date.now() - start,
    });
  }

  async processPendingJobs(batchSize = 10): Promise<ProcessResult> {
    if (this.isRunning) {
      return { processed: 0, succeeded: 0, failed: 0 };
    }

    this.isRunning = true;
    let processed = 0;
    let succeeded = 0;
    let failed = 0;

    try {
      // 1. Recover any stale abandoned jobs from crashed workers
      await recoverStaleJobs(5).catch((err) => {
        logger.warn("Non-fatal stale job recovery warning", { error: String(err) });
      });

      // 2. Atomically acquire and lock pending jobs using FOR UPDATE SKIP LOCKED
      const jobs = await fetchAndLockJobs(batchSize);

      for (const job of jobs) {
        processed++;
        try {
          await this.processJob(job);
          await markJobCompleted(job.id);
          succeeded++;
        } catch (err: unknown) {
          const errorMsg = err instanceof Error ? err.message : String(err);
          logger.error("Background job processing failed", err, {
            jobId: job.id,
            jobType: job.job_type,
          });
          await markJobFailed(job.id, errorMsg, true);
          failed++;
        }
      }
    } finally {
      this.isRunning = false;
    }

    return { processed, succeeded, failed };
  }
}

export const backgroundWorker = new BackgroundWorker();

/**
 * Triggers an asynchronous inline run of the background worker without blocking
 * the calling request/turn.
 */
export function triggerAsyncWorker(): void {
  setImmediate(() => {
    backgroundWorker.processPendingJobs(5).catch((err) => {
      logger.error("Async worker background cycle failed", err);
    });
  });
}
