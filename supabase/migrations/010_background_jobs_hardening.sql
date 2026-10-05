-- ==============================================================================
-- Migration 010: Background Jobs Queue Hardening & Lease Recovery
-- ==============================================================================

DO $$
BEGIN
  -- 1. Add idempotency_key column
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns 
    WHERE table_schema = 'public' AND table_name = 'background_jobs' AND column_name = 'idempotency_key'
  ) THEN
    ALTER TABLE public.background_jobs ADD COLUMN idempotency_key TEXT NULL;
  END IF;

  -- 2. Add locked_at column for lease timeouts
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns 
    WHERE table_schema = 'public' AND table_name = 'background_jobs' AND column_name = 'locked_at'
  ) THEN
    ALTER TABLE public.background_jobs ADD COLUMN locked_at TIMESTAMPTZ NULL;
  END IF;

  -- 3. Add locked_by column to identify worker instances
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns 
    WHERE table_schema = 'public' AND table_name = 'background_jobs' AND column_name = 'locked_by'
  ) THEN
    ALTER TABLE public.background_jobs ADD COLUMN locked_by TEXT NULL;
  END IF;
END $$;

-- Partial unique index on active jobs with idempotency key
CREATE UNIQUE INDEX IF NOT EXISTS uq_background_jobs_active_idempotency
  ON public.background_jobs (idempotency_key)
  WHERE idempotency_key IS NOT NULL AND status IN ('pending', 'processing');

-- Fast index for stale lease recovery
CREATE INDEX IF NOT EXISTS idx_background_jobs_stale_recovery
  ON public.background_jobs (status, locked_at)
  WHERE status = 'processing';
