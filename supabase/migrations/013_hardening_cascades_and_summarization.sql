-- ==============================================================================
-- Migration 013: Session Summarization Job, Retry Policy & User FK Cascades
-- ==============================================================================

-- 1. Allow 'session_summarization' job type (with 2s, 8s backoff before dead-letter at max_retries=3)
DO $$
DECLARE
  constraint_name TEXT;
BEGIN
  SELECT c.conname INTO constraint_name
  FROM pg_constraint c
  JOIN pg_class t ON t.oid = c.conrelid
  JOIN pg_namespace n ON n.oid = t.relnamespace
  WHERE n.nspname = 'public'
    AND t.relname = 'background_jobs'
    AND c.contype = 'c'
    AND pg_get_constraintdef(c.oid) ILIKE '%job_type%';

  IF constraint_name IS NOT NULL THEN
    EXECUTE format('ALTER TABLE public.background_jobs DROP CONSTRAINT %I', constraint_name);
  END IF;

  ALTER TABLE public.background_jobs
    ADD CONSTRAINT chk_background_jobs_job_type
    CHECK (job_type IN ('memory_extraction', 'turn_indexing', 'memory_indexing', 'session_summarization'));

  ALTER TABLE public.background_jobs
    ALTER COLUMN max_retries SET DEFAULT 3;
END $$;

-- 2. Enforce FK ON DELETE CASCADE to public.users(id) across user-owned tables (clean orphan test rows first)
DO $$
BEGIN
  DELETE FROM public.sessions s WHERE NOT EXISTS (SELECT 1 FROM public.users u WHERE u.id = s.user_id);
  DELETE FROM public.memories m WHERE NOT EXISTS (SELECT 1 FROM public.users u WHERE u.id = m.user_id);
  DELETE FROM public.conversation_turns ct WHERE NOT EXISTS (SELECT 1 FROM public.users u WHERE u.id = ct.user_id);
  DELETE FROM public.tool_executions te WHERE NOT EXISTS (SELECT 1 FROM public.users u WHERE u.id = te.user_id);
  DELETE FROM public.background_jobs bj WHERE NOT EXISTS (SELECT 1 FROM public.users u WHERE u.id = bj.user_id);

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_sessions_user_id') THEN
    ALTER TABLE public.sessions
      ADD CONSTRAINT fk_sessions_user_id FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_memories_user_id') THEN
    ALTER TABLE public.memories
      ADD CONSTRAINT fk_memories_user_id FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_conversation_turns_user_id') THEN
    ALTER TABLE public.conversation_turns
      ADD CONSTRAINT fk_conversation_turns_user_id FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_tool_executions_user_id') THEN
    ALTER TABLE public.tool_executions
      ADD CONSTRAINT fk_tool_executions_user_id FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_background_jobs_user_id') THEN
    ALTER TABLE public.background_jobs
      ADD CONSTRAINT fk_background_jobs_user_id FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;
  END IF;
END $$;
