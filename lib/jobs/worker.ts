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
  private activeRun: Promise<ProcessResult> | null = null;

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

      case "session_summarization": {
        const payload = job.payload as { sessionId: string };
        if (!payload.sessionId) {
          throw new Error("Missing sessionId in session_summarization payload");
        }

        const sessRes = await query<{
          id: string;
          summary: string | null;
          summary_through_message_id: string | null;
        }>(
          `SELECT id, summary, summary_through_message_id
           FROM public.sessions
           WHERE id = $1 AND user_id = $2`,
          [payload.sessionId, job.user_id]
        );
        const sess = sessRes.rows[0];
        if (!sess) break;

        // Keep newest 12 messages verbatim; summarize everything older than those 12
        const olderMsgs = await query<{
          id: string;
          role: string;
          content: string;
          created_at: string;
        }>(
          `WITH recent_tail AS (
             SELECT id FROM public.messages
             WHERE session_id = $1 AND status = 'completed'
             ORDER BY created_at DESC, id DESC
             LIMIT 12
           )
           SELECT m.id, m.role, m.content, m.created_at
           FROM public.messages m
           WHERE m.session_id = $1
             AND m.status = 'completed'
             AND NOT EXISTS (SELECT 1 FROM recent_tail rt WHERE rt.id = m.id)
             AND (
               $2::uuid IS NULL
               OR m.created_at > COALESCE(
                 (SELECT created_at FROM public.messages WHERE id = $2::uuid),
                 '-infinity'::timestamptz
               )
             )
           ORDER BY m.created_at ASC, m.id ASC`,
          [payload.sessionId, sess.summary_through_message_id]
        );

        if (olderMsgs.rows.length < 4) break;

        const transcript = olderMsgs.rows
          .map((m) => `${m.role}: ${m.content.slice(0, 400)}`)
          .join("\n")
          .slice(0, 4000);
        const lastSummarizedId = olderMsgs.rows[olderMsgs.rows.length - 1].id;

        const { getEnv } = await import("@/lib/env");
        const { getLLMRouter } = await import("@/lib/llm/router");
        let summaryText = "";
        if (getEnv().LLM_PROVIDER === "mock") {
          summaryText = [sess.summary, `Summarized ${olderMsgs.rows.length} earlier messages.`]
            .filter(Boolean)
            .join(" ");
        } else {
          const gen = await getLLMRouter().generate({
            messages: [
              {
                role: "system",
                content:
                  "Update a concise factual rolling summary of this conversation segment for long-term session context. Preserve decisions, names, constraints, and open items under 180 words.",
              },
              {
                role: "user",
                content: `${sess.summary ? `Prior summary:\n${sess.summary}\n\n` : ""}New messages:\n${transcript}`,
              },
            ],
            temperature: 0,
            maxOutputTokens: 300,
          });
          summaryText = gen.content.trim();
        }

        if (summaryText) {
          await query(
            `UPDATE public.sessions
             SET summary = $2, summary_through_message_id = $3, updated_at = now()
             WHERE id = $1`,
            [payload.sessionId, summaryText, lastSummarizedId]
          );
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
    if (this.activeRun) {
      await this.activeRun.catch(() => undefined);
    }
    if (this.isRunning) {
      return { processed: 0, succeeded: 0, failed: 0 };
    }

    this.isRunning = true;
    let processed = 0;
    let succeeded = 0;
    let failed = 0;

    const runPromise = (async (): Promise<ProcessResult> => {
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
        this.activeRun = null;
      }

      return { processed, succeeded, failed };
    })();

    this.activeRun = runPromise;
    return runPromise;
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
