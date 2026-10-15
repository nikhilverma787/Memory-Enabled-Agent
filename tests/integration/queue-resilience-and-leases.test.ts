import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { query } from "@/lib/db/client";
import {
  enqueueBackgroundJob,
  fetchAndLockJobs,
  markJobCompleted,
  markJobFailed,
  recoverStaleJobs,
} from "@/lib/jobs/queue";

describe("Background Queue Resilience, Lease Recovery & Idempotency Suite", () => {
  let testUserId: string;

  beforeEach(async () => {
    const userRes = await query<{ id: string }>(
      `INSERT INTO public.users (email, password_hash)
       VALUES ($1, 'hashed_pwd')
       RETURNING id`,
      [`queue-test-${Date.now()}@example.com`]
    );
    testUserId = userRes.rows[0].id;
  });

  afterEach(async () => {
    if (testUserId) {
      await query(`DELETE FROM public.background_jobs WHERE user_id = $1`, [testUserId]);
      await query(`DELETE FROM public.users WHERE id = $1`, [testUserId]);
    }
  });

  it("should prevent duplicate job insertions when idempotency key is supplied", async () => {
    const idempotencyKey = `idemp-key-${Date.now()}`;

    const job1 = await enqueueBackgroundJob(
      testUserId,
      "memory_extraction",
      { message: "First attempt" },
      0,
      idempotencyKey
    );

    const job2 = await enqueueBackgroundJob(
      testUserId,
      "memory_extraction",
      { message: "Duplicate attempt" },
      0,
      idempotencyKey
    );

    expect(job1).toBeDefined();
    expect(job2).toBeDefined();
    expect(job1?.id).toBe(job2?.id);

    // Verify only 1 job exists in database
    const countRes = await query<{ count: string }>(
      `SELECT count(*) FROM public.background_jobs WHERE idempotency_key = $1`,
      [idempotencyKey]
    );
    expect(parseInt(countRes.rows[0].count, 10)).toBe(1);
  });

  it("should atomically acquire and lock pending jobs using fetchAndLockJobs", async () => {
    const job = await enqueueBackgroundJob(testUserId, "turn_indexing", {
      turnId: "turn-123",
      content: "Hello",
    });
    expect(job).toBeDefined();

    const workerId = `test-worker-${process.pid}`;
    const lockedJobs = await fetchAndLockJobs(10, workerId);

    const myJob = lockedJobs.find((j) => j.id === job?.id);
    expect(myJob).toBeDefined();
    expect(myJob?.status).toBe("processing");
    expect(myJob?.locked_by).toBe(workerId);
    expect(myJob?.locked_at).toBeDefined();

    // Release any jobs belonging to parallel test files, and complete our own test job
    for (const locked of lockedJobs) {
      if (locked.id === job?.id) {
        await markJobCompleted(locked.id);
      } else {
        await query(
          `UPDATE public.background_jobs
           SET status = 'pending', locked_at = NULL, locked_by = NULL
           WHERE id = $1 AND status = 'processing'`,
          [locked.id]
        );
      }
    }
  });

  it("should recover stale processing jobs when lease expires", async () => {
    const job = await enqueueBackgroundJob(testUserId, "turn_indexing", {
      turnId: "turn-stale",
      content: "Abandoned turn",
    });
    expect(job).toBeDefined();

    // Simulate worker crashing while job is processing (locked 10 minutes ago)
    await query(
      `UPDATE public.background_jobs
       SET status = 'processing',
           locked_at = now() - interval '10 minutes',
           updated_at = now() - interval '10 minutes'
       WHERE id = $1`,
      [job?.id]
    );

    // Run lease recovery
    const recoveredCount = await recoverStaleJobs(5);
    expect(recoveredCount).toBeGreaterThanOrEqual(1);

    const checkRes = await query<{ status: string; last_error: string; retry_count: number }>(
      `SELECT status, last_error, retry_count FROM public.background_jobs WHERE id = $1`,
      [job?.id]
    );
    expect(checkRes.rows[0].status).toBe("pending");
    expect(checkRes.rows[0].retry_count).toBe(1);
    expect(checkRes.rows[0].last_error).toContain("Lease expired");
  });

  it("should transition to failed status when max_retries is reached", async () => {
    const job = await enqueueBackgroundJob(testUserId, "turn_indexing", {
      turnId: "turn-fail",
      content: "Fail test",
    });
    expect(job).toBeDefined();

    // Simulate repeated failures up to max_retries
    if (job) {
      await markJobFailed(job.id, "Attempt 1 error", true);
      await markJobFailed(job.id, "Attempt 2 error", true);
      await markJobFailed(job.id, "Final fatal error", true);

      const checkRes = await query<{ status: string; retry_count: number; last_error: string }>(
        `SELECT status, retry_count, last_error FROM public.background_jobs WHERE id = $1`,
        [job.id]
      );
      expect(checkRes.rows[0].status).toBe("failed");
      expect(checkRes.rows[0].retry_count).toBe(3);
      expect(checkRes.rows[0].last_error).toBe("Final fatal error");
    }
  });
});
