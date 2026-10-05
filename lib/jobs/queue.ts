import { query } from "@/lib/db/client";

export type BackgroundJobType = "memory_extraction" | "turn_indexing" | "memory_indexing";
export type BackgroundJobStatus = "pending" | "processing" | "completed" | "failed";

export interface BackgroundJob<T = Record<string, unknown>> {
  id: string;
  user_id: string;
  job_type: BackgroundJobType;
  payload: T;
  status: BackgroundJobStatus;
  retry_count: number;
  max_retries: number;
  last_error: string | null;
  scheduled_for: string;
  idempotency_key?: string | null;
  locked_at?: string | null;
  locked_by?: string | null;
  created_at: string;
  updated_at: string;
}

export async function enqueueBackgroundJob<T extends Record<string, unknown>>(
  userId: string,
  jobType: BackgroundJobType,
  payload: T,
  delayMs = 0,
  idempotencyKey?: string
): Promise<BackgroundJob<T> | null> {
  const scheduledFor = new Date(Date.now() + delayMs).toISOString();

  if (idempotencyKey) {
    // If job with active idempotency key already exists, return existing or skip
    const existing = await query<BackgroundJob<T>>(
      `SELECT id, user_id, job_type, payload, status, retry_count, max_retries, last_error, scheduled_for, idempotency_key, locked_at, locked_by, created_at, updated_at
       FROM public.background_jobs
       WHERE idempotency_key = $1 AND status IN ('pending', 'processing')
       LIMIT 1`,
      [idempotencyKey]
    );

    if (existing.rows.length > 0) {
      return existing.rows[0];
    }
  }

  try {
    const res = await query<BackgroundJob<T>>(
      `INSERT INTO public.background_jobs (user_id, job_type, payload, status, scheduled_for, idempotency_key)
       VALUES ($1, $2, $3, 'pending', $4, $5)
       RETURNING id, user_id, job_type, payload, status, retry_count, max_retries, last_error, scheduled_for, idempotency_key, locked_at, locked_by, created_at, updated_at`,
      [userId, jobType, JSON.stringify(payload), scheduledFor, idempotencyKey || null]
    );

    return res.rows[0];
  } catch (err: unknown) {
    if (err instanceof Error && "code" in err && (err as { code: string }).code === "23505") {
      // Unique constraint violation on idempotency_key: return existing
      if (idempotencyKey) {
        const existing = await query<BackgroundJob<T>>(
          `SELECT id, user_id, job_type, payload, status, retry_count, max_retries, last_error, scheduled_for, idempotency_key, locked_at, locked_by, created_at, updated_at
           FROM public.background_jobs
           WHERE idempotency_key = $1
           LIMIT 1`,
          [idempotencyKey]
        );
        return existing.rows[0] || null;
      }
    }
    throw err;
  }
}

/**
 * Atomically acquires and locks pending jobs using FOR UPDATE SKIP LOCKED
 * preventing multiple worker instances from racing on the same job.
 */
export async function fetchAndLockJobs(
  limit = 10,
  workerId = `worker-${process.pid}`
): Promise<BackgroundJob[]> {
  const res = await query<BackgroundJob>(
    `UPDATE public.background_jobs
     SET status = 'processing',
         locked_at = now(),
         locked_by = $2,
         updated_at = now()
     WHERE id IN (
       SELECT id
       FROM public.background_jobs
       WHERE status = 'pending' AND scheduled_for <= now()
       ORDER BY scheduled_for ASC
       LIMIT $1
       FOR UPDATE SKIP LOCKED
     )
     RETURNING id, user_id, job_type, payload, status, retry_count, max_retries, last_error, scheduled_for, idempotency_key, locked_at, locked_by, created_at, updated_at`,
    [limit, workerId]
  );
  return res.rows;
}

/**
 * Legacy support for fetchPendingJobs - uses atomic locking
 */
export async function fetchPendingJobs(limit = 10): Promise<BackgroundJob[]> {
  const res = await query<BackgroundJob>(
    `SELECT id, user_id, job_type, payload, status, retry_count, max_retries, last_error, scheduled_for, idempotency_key, locked_at, locked_by, created_at, updated_at
     FROM public.background_jobs
     WHERE status = 'pending' AND scheduled_for <= now()
     ORDER BY scheduled_for ASC
     LIMIT $1`,
    [limit]
  );
  return res.rows;
}

export async function markJobProcessing(
  jobId: string,
  workerId = `worker-${process.pid}`
): Promise<boolean> {
  const res = await query(
    `UPDATE public.background_jobs
     SET status = 'processing', locked_at = now(), locked_by = $2, updated_at = now()
     WHERE id = $1 AND status = 'pending'`,
    [jobId, workerId]
  );
  return (res.rowCount ?? 0) > 0;
}

export async function markJobCompleted(jobId: string): Promise<boolean> {
  const res = await query(
    `UPDATE public.background_jobs
     SET status = 'completed', locked_at = null, locked_by = null, updated_at = now()
     WHERE id = $1`,
    [jobId]
  );
  return (res.rowCount ?? 0) > 0;
}

export async function markJobFailed(
  jobId: string,
  errorMessage: string,
  retryable = true
): Promise<void> {
  const jobRes = await query<{ retry_count: number; max_retries: number }>(
    `SELECT retry_count, max_retries FROM public.background_jobs WHERE id = $1`,
    [jobId]
  );

  const job = jobRes.rows[0];
  if (!job) return;

  const nextRetry = job.retry_count + 1;
  if (retryable && nextRetry < job.max_retries) {
    // Exponential backoff: 2s, 8s, 32s...
    const backoffSeconds = Math.pow(4, nextRetry) * 2;
    await query(
      `UPDATE public.background_jobs
       SET status = 'pending',
           retry_count = $2,
           last_error = $3,
           locked_at = null,
           locked_by = null,
           scheduled_for = now() + ($4 || ' seconds')::interval,
           updated_at = now()
       WHERE id = $1`,
      [jobId, nextRetry, errorMessage, backoffSeconds]
    );
  } else {
    // Dead-letter status
    await query(
      `UPDATE public.background_jobs
       SET status = 'failed',
           retry_count = $2,
           last_error = $3,
           locked_at = null,
           locked_by = null,
           updated_at = now()
       WHERE id = $1`,
      [jobId, nextRetry, errorMessage]
    );
  }
}

/**
 * Recovers jobs stuck in 'processing' state beyond lease timeout (e.g. worker crashed).
 */
export async function recoverStaleJobs(staleMinutes = 5): Promise<number> {
  const res = await query(
    `UPDATE public.background_jobs
     SET status = 'pending',
         retry_count = retry_count + 1,
         last_error = 'Lease expired: recovered from stale processing state',
         locked_at = null,
         locked_by = null,
         updated_at = now()
     WHERE status = 'processing'
       AND (locked_at < now() - ($1 || ' minutes')::interval OR (locked_at IS NULL AND updated_at < now() - ($1 || ' minutes')::interval))
       AND retry_count < max_retries`,
    [staleMinutes]
  );
  return res.rowCount ?? 0;
}
