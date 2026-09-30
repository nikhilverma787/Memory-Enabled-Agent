import {
  fetchPendingJobs,
  markJobProcessing,
  markJobCompleted,
  markJobFailed,
  BackgroundJob,
} from "./queue";
import { query } from "@/lib/db/client";
import { getEmbeddingService } from "@/lib/retrieval/embeddings";
import { createMemoryForUser } from "@/lib/db/queries/memories";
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
        const vector = await embeddingService.generateEmbedding(payload.content);
        if (vector) {
          const vectorStr = `[${vector.join(",")}]`;
          await query(
            `UPDATE public.conversation_turns
             SET embedding = $2, embedding_vec = $3::vector, status = 'completed', updated_at = now()
             WHERE id = $1`,
            [payload.turnId, vector, vectorStr]
          );
        }
        break;
      }

      case "memory_indexing": {
        const payload = job.payload as { memoryId: string; content: string };
        if (!payload.memoryId || !payload.content) {
          throw new Error("Missing memoryId or content in memory_indexing payload");
        }

        const embeddingService = getEmbeddingService();
        const vector = await embeddingService.generateEmbedding(payload.content);
        if (vector) {
          const vectorStr = `[${vector.join(",")}]`;
          await query(
            `UPDATE public.memories
             SET embedding = $2, embedding_vec = $3::vector, updated_at = now()
             WHERE id = $1`,
            [payload.memoryId, vector, vectorStr]
          );
        }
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

        // Rule-based heuristic extraction for explicit user preferences and constraints
        const userText = payload.userMessage;
        const preferencePatterns = [
          /(?:i prefer|my preference is|always use|prefer)\s+([a-zA-Z0-9_.\-#+ ]+)/i,
          /(?:i work with|i am using|my stack is|i code in)\s+([a-zA-Z0-9_.\-#+ ]+)/i,
          /(?:remember that|note that|keep in mind)\s+([a-zA-Z0-9_.\-#+ ,]+)/i,
        ];

        for (const pattern of preferencePatterns) {
          const match = userText.match(pattern);
          if (match && match[1]) {
            const extractedSnippet = match[1].trim();
            if (extractedSnippet.length > 3 && extractedSnippet.length < 120) {
              const memoryContent = `User preference: ${extractedSnippet}`;
              const key = `pref_${extractedSnippet.toLowerCase().replace(/[^a-z0-9]/g, "_").slice(0, 30)}`;

              try {
                const mem = await createMemoryForUser(job.user_id, memoryContent, {
                  category: "global",
                  key,
                  sourceSessionId: payload.sessionId,
                });

                // Generate vector embedding for the newly created memory
                const embeddingService = getEmbeddingService();
                const vector = await embeddingService.generateEmbedding(memoryContent);
                if (vector) {
                  const vectorStr = `[${vector.join(",")}]`;
                  await query(
                    `UPDATE public.memories SET embedding = $2, embedding_vec = $3::vector WHERE id = $1`,
                    [mem.id, vector, vectorStr]
                  );
                }
              } catch (err: unknown) {
                // If unique key or duplicate content already exists, safely ignore duplicate
                if (err instanceof Error && "code" in err && (err as { code: string }).code === "23505") {
                  logger.debug("Memory already exists, skipping duplicate insertion", { key });
                } else {
                  throw err;
                }
              }
            }
          }
        }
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
      const jobs = await fetchPendingJobs(batchSize);

      for (const job of jobs) {
        const locked = await markJobProcessing(job.id);
        if (!locked) continue;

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
