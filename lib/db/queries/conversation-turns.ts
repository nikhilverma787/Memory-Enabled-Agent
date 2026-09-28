import { query } from "@/lib/db/client";
import { getEmbeddingService } from "@/lib/retrieval/embeddings";
import { getEnv } from "@/lib/env";

export interface ConversationTurn {
  id: string;
  user_id: string;
  session_id: string;
  user_message_id: string;
  assistant_message_id: string;
  client_turn_id: string;
  searchable_content: string;
  embedding: number[] | null;
  embedding_vec?: string | null;
  embedding_model: string | null;
  retry_count: number;
  last_error: string | null;
  status: "pending" | "completed" | "failed";
  created_at: string;
  updated_at: string;
}

export interface CrossSessionTurnExcerpt {
  turnId: string;
  sessionId: string;
  sessionTitle: string;
  userContent: string;
  assistantContent: string;
  similarityDistance?: number;
  retrievalMethod?: "native_vector" | "custom_vector" | "keyword";
  userCreatedAt?: string;
  assistantCreatedAt?: string;
  createdAt?: string;
}

export interface IndexTurnInput {
  userId: string;
  sessionId: string;
  clientTurnId: string;
  userMessageId: string;
  assistantMessageId: string;
  userContent: string;
  assistantContent: string;
}

/**
 * Format conversation turn into a unified searchable text representation
 */
export function formatSearchableContent(userContent: string, assistantContent: string): string {
  const cleanAssistant = assistantContent.slice(0, 2500).trim();
  return `User:\n${userContent.trim()}\n\nAssistant:\n${cleanAssistant}`;
}

/**
 * Index a completed conversation turn for semantic and keyword retrieval.
 * Automatically populates both float8[] embedding and native pgvector embedding_vec.
 * Safe failure handling: If embedding generation fails (network, 429, timeout, error),
 * the turn is recorded with status = 'failed' without breaking the chat session.
 */
export async function indexConversationTurn(input: IndexTurnInput): Promise<string | null> {
  const {
    userId,
    sessionId,
    clientTurnId,
    userMessageId,
    assistantMessageId,
    userContent,
    assistantContent,
  } = input;

  const searchableContent = formatSearchableContent(userContent, assistantContent);
  const embeddingService = getEmbeddingService();
  
  let embedding: number[] | null = null;
  let lastError: string | null = null;

  try {
    embedding = await embeddingService.generateEmbedding(searchableContent);
  } catch (err: unknown) {
    const rawError = err instanceof Error ? err.message : String(err);
    // Safe diagnostic error: truncate and avoid logging sensitive contents
    lastError = rawError.slice(0, 300);
    console.warn("Inline embedding generation encountered error, recording turn as failed:", lastError);
    embedding = null;
  }

  const isSuccessful = Array.isArray(embedding) && embedding.length === 1536;
  const configuredModel = embeddingService.getModelName?.() || getEnv().EMBEDDING_MODEL;
  const embeddingModel = isSuccessful ? configuredModel : null;
  const status: "completed" | "failed" = isSuccessful ? "completed" : "failed";

  if (!isSuccessful && !lastError) {
    lastError = "Embedding service returned null or non-1536 vector";
  }

  try {
    const res = await query<{ id: string }>(
      `INSERT INTO public.conversation_turns (
        user_id, session_id, user_message_id, assistant_message_id,
        client_turn_id, searchable_content, embedding, embedding_vec, embedding_model,
        status, last_error
      )
      VALUES ($1, $2, $3, $4, $5, $6, $7, $7::float8[]::vector, $8, $9, $10)
      ON CONFLICT (session_id, client_turn_id) DO UPDATE
      SET user_message_id = EXCLUDED.user_message_id,
          assistant_message_id = EXCLUDED.assistant_message_id,
          searchable_content = EXCLUDED.searchable_content,
          embedding = EXCLUDED.embedding,
          embedding_vec = EXCLUDED.embedding_vec,
          embedding_model = EXCLUDED.embedding_model,
          status = EXCLUDED.status,
          last_error = EXCLUDED.last_error,
          updated_at = now()
      RETURNING id`,
      [
        userId,
        sessionId,
        userMessageId,
        assistantMessageId,
        clientTurnId,
        searchableContent,
        isSuccessful ? embedding : null,
        embeddingModel,
        status,
        isSuccessful ? null : lastError,
      ]
    );

    return res.rows[0]?.id || null;
  } catch (err) {
    console.warn("Failed to persist conversation turn into database:", err);
    return null;
  }
}

/**
 * Restartable, bounded batch backfill for native vectors.
 */
export async function backfillNativeVectors(batchSize = 100): Promise<{ converted: number; skipped: number; failed: number }> {
  const rows = await query<{ id: string; embedding: number[] }>(
    `SELECT id, embedding
     FROM public.conversation_turns
     WHERE embedding IS NOT NULL
       AND embedding_vec IS NULL
     LIMIT $1`,
    [batchSize]
  );

  let converted = 0;
  let skipped = 0;
  let failed = 0;

  for (const row of rows.rows) {
    if (!row.embedding || row.embedding.length !== 1536) {
      skipped++;
      continue;
    }
    try {
      await query(
        `UPDATE public.conversation_turns
         SET embedding_vec = $1::float8[]::vector, updated_at = now()
         WHERE id = $2`,
        [row.embedding, row.id]
      );
      converted++;
    } catch {
      failed++;
    }
  }

  return { converted, skipped, failed };
}

export interface SearchCrossSessionInput {
  userId: string;
  currentMessage: string;
  currentSessionId?: string;
  limit?: number;
  relevanceThreshold?: number; // Maximum cosine distance
}

/**
 * Search completed conversation turns across other sessions for the authenticated user.
 * 1. Primary: Native pgvector cosine-distance operator (<=>) with HNSW index acceleration.
 * 2. Controlled Fallback: Custom PL/pgSQL cosine_distance function on float8[].
 * 3. Secondary Fallback: Full-text keyword search.
 */
export async function searchCrossSessionTurns(
  input: SearchCrossSessionInput
): Promise<CrossSessionTurnExcerpt[]> {
  const {
    userId,
    currentMessage,
    currentSessionId,
    limit = 3,
  } = input;

  const defaultThreshold = Number(process.env.CROSS_SESSION_SIMILARITY_THRESHOLD) || 0.50;
  const relevanceThreshold = input.relevanceThreshold ?? defaultThreshold;

  const trimmed = currentMessage.trim();
  if (!trimmed) return [];

  const embeddingService = getEmbeddingService();
  let queryVector: number[] | null = null;
  try {
    queryVector = await embeddingService.generateEmbedding(trimmed);
  } catch (err) {
    console.warn("Query vector embedding generation failed, proceeding to keyword search:", err);
    queryVector = null;
  }

  // 1. Semantic Vector Search
  if (queryVector && queryVector.length > 0) {
    const currentModel = embeddingService.getModelName?.() || getEnv().EMBEDDING_MODEL;
    const params: unknown[] = [queryVector, userId, currentModel, relevanceThreshold, limit];
    
    let sessionFilter = "";
    if (currentSessionId) {
      params.push(currentSessionId);
      sessionFilter = `AND ct.session_id != $${params.length}`;
    }

    // 1A. Primary: Native pgvector <=> operator with HNSW index
    try {
      const nativeVectorSql = `
        SELECT
          ct.id AS "turnId",
          ct.session_id AS "sessionId",
          s.title AS "sessionTitle",
          um.content AS "userContent",
          am.content AS "assistantContent",
          um.created_at AS "userCreatedAt",
          am.created_at AS "assistantCreatedAt",
          ct.created_at AS "createdAt",
          (ct.embedding_vec <=> $1::float8[]::vector) AS "similarityDistance"
        FROM public.conversation_turns ct
        JOIN public.sessions s ON s.id = ct.session_id
        JOIN public.messages um ON um.id = ct.user_message_id
        JOIN public.messages am ON am.id = ct.assistant_message_id
        WHERE ct.user_id = $2
          AND ct.status = 'completed'
          AND ct.embedding_vec IS NOT NULL
          AND ct.embedding_model = $3
          ${sessionFilter}
          AND (ct.embedding_vec <=> $1::float8[]::vector) <= $4
        ORDER BY "similarityDistance" ASC, ct.created_at DESC, ct.id ASC
        LIMIT $5
      `;

      const nativeResult = await query<CrossSessionTurnExcerpt>(nativeVectorSql, params);
      if (nativeResult.rows.length > 0) {
        return nativeResult.rows.map((r) => ({ ...r, retrievalMethod: "native_vector" }));
      }
    } catch (nativeErr) {
      console.warn("Native pgvector search failed, proceeding to controlled custom fallback:", nativeErr);
    }

    // 1B. Controlled Fallback: Custom PL/pgSQL cosine_distance on float8[]
    try {
      const fallbackVectorSql = `
        SELECT
          ct.id AS "turnId",
          ct.session_id AS "sessionId",
          s.title AS "sessionTitle",
          um.content AS "userContent",
          am.content AS "assistantContent",
          um.created_at AS "userCreatedAt",
          am.created_at AS "assistantCreatedAt",
          ct.created_at AS "createdAt",
          public.cosine_distance(ct.embedding, $1) AS "similarityDistance"
        FROM public.conversation_turns ct
        JOIN public.sessions s ON s.id = ct.session_id
        JOIN public.messages um ON um.id = ct.user_message_id
        JOIN public.messages am ON am.id = ct.assistant_message_id
        WHERE ct.user_id = $2
          AND ct.status = 'completed'
          AND ct.embedding IS NOT NULL
          AND ct.embedding_model = $3
          ${sessionFilter}
          AND public.cosine_distance(ct.embedding, $1) <= $4
        ORDER BY "similarityDistance" ASC, ct.created_at DESC, ct.id ASC
        LIMIT $5
      `;

      const fallbackResult = await query<CrossSessionTurnExcerpt>(fallbackVectorSql, params);
      if (fallbackResult.rows.length > 0) {
        return fallbackResult.rows.map((r) => ({ ...r, retrievalMethod: "custom_vector" }));
      }
    } catch (fallbackErr) {
      console.warn("Custom float8 fallback vector search failed:", fallbackErr);
    }
  }

  // 2. Keyword / Full-Text Search Fallback
  const keywords = trimmed
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter((w) => w.length >= 3);

  if (keywords.length === 0) return [];

  const orQuery = keywords.join(" | ");
  const params: unknown[] = [userId, orQuery, keywords, limit];
  let sessionFilter = "";
  if (currentSessionId) {
    params.push(currentSessionId);
    sessionFilter = `AND ct.session_id != $${params.length}`;
  }

  try {
    const ftsSql = `
      SELECT
        ct.id AS "turnId",
        ct.session_id AS "sessionId",
        s.title AS "sessionTitle",
        um.content AS "userContent",
        am.content AS "assistantContent",
        um.created_at AS "userCreatedAt",
        am.created_at AS "assistantCreatedAt",
        ct.created_at AS "createdAt",
        ts_rank(to_tsvector('english', ct.searchable_content), to_tsquery('english', $2)) AS rank
      FROM public.conversation_turns ct
      JOIN public.sessions s ON s.id = ct.session_id
      JOIN public.messages um ON um.id = ct.user_message_id
      JOIN public.messages am ON am.id = ct.assistant_message_id
      WHERE ct.user_id = $1
        AND ct.searchable_content IS NOT NULL
        AND ct.status IN ('completed', 'failed', 'pending')
        ${sessionFilter}
        AND (
          to_tsvector('english', ct.searchable_content) @@ to_tsquery('english', $2)
          OR EXISTS (
            SELECT 1 FROM unnest($3::text[]) AS kw
            WHERE ct.searchable_content ILIKE '%' || kw || '%'
          )
        )
      ORDER BY rank DESC, ct.created_at DESC, ct.id ASC
      LIMIT $4
    `;

    const ftsResult = await query<CrossSessionTurnExcerpt>(ftsSql, params);
    return ftsResult.rows.map((r) => ({ ...r, retrievalMethod: "keyword" }));
  } catch (err) {
    console.warn("Keyword fallback search failed:", err);
    return [];
  }
}
