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
  created_at: string;
  updated_at: string;
}

export async function enqueueBackgroundJob<T extends Record<string, unknown>>(
  userId: string,
  jobType: BackgroundJobType,
  payload: T,
  delayMs = 0
): Promise<BackgroundJob<T>> {
  const scheduledFor = new Date(Date.now() + delayMs).toISOString();

  const res = await query<BackgroundJob<T>>(
    `INSERT INTO public.background_jobs (user_id, job_type, payload, status, scheduled_for)
     VALUES ($1, $2, $3, 'pending', $4)
     RETURNING id, user_id, job_type, payload, status, retry_count, max_retries, last_error, scheduled_for, created_at, updated_at`,
    [userId, jobType, JSON.stringify(payload), scheduledFor]
  );

  return res.rows[0];
}

export async function fetchPendingJobs(limit = 10): Promise<BackgroundJob[]> {
  const res = await query<BackgroundJob>(
    `SELECT id, user_id, job_type, payload, status, retry_count, max_retries, last_error, scheduled_for, created_at, updated_at
     FROM public.background_jobs
     WHERE status = 'pending' AND scheduled_for <= now()
     ORDER BY scheduled_for ASC
     LIMIT $1`,
    [limit]
  );
  return res.rows;
}

export async function markJobProcessing(jobId: string): Promise<boolean> {
  const res = await query(
    `UPDATE public.background_jobs
     SET status = 'processing', updated_at = now()
     WHERE id = $1 AND status = 'pending'`,
    [jobId]
  );
  return (res.rowCount ?? 0) > 0;
}

export async function markJobCompleted(jobId: string): Promise<boolean> {
  const res = await query(
    `UPDATE public.background_jobs
     SET status = 'completed', updated_at = now()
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
           scheduled_for = now() + ($4 || ' seconds')::interval,
           updated_at = now()
       WHERE id = $1`,
      [jobId, nextRetry, errorMessage, backoffSeconds]
    );
  } else {
    await query(
      `UPDATE public.background_jobs
       SET status = 'failed',
           retry_count = $2,
           last_error = $3,
           updated_at = now()
       WHERE id = $1`,
      [jobId, nextRetry, errorMessage]
    );
  }
}
