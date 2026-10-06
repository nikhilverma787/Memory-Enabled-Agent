import { query } from "@/lib/db/client";
import { getEmbeddingService } from "@/lib/retrieval/embeddings";
import { getEnv } from "@/lib/env";
import { logger } from "@/lib/observability/logger";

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
  const expectedDims = embeddingService.getDimensions();

  let embedding: number[] | null = null;
  let lastError: string | null = null;

  try {
    embedding = await embeddingService.generateEmbedding(searchableContent);
  } catch (err: unknown) {
    const rawError = err instanceof Error ? err.message : String(err);
    lastError = rawError.slice(0, 300);
    logger.warn("Inline embedding generation encountered error, recording turn as failed", {
      lastError,
    });
    embedding = null;
  }

  const isSuccessful = Array.isArray(embedding) && embedding.length === expectedDims;
  const configuredModel = embeddingService.getModelName?.() || getEnv().EMBEDDING_MODEL;
  const embeddingModel = isSuccessful ? configuredModel : null;
  const status: "completed" | "failed" = isSuccessful ? "completed" : "failed";

  if (!isSuccessful && !lastError) {
    lastError = `Embedding service returned null or non-${expectedDims}d vector`;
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

    const turnId = res.rows[0]?.id || null;
    if (turnId && status === "failed" && getEnv().EMBEDDING_PROVIDER !== "none") {
      import("@/lib/jobs/queue")
        .then(({ enqueueBackgroundJob }) =>
          enqueueBackgroundJob(
            userId,
            "turn_indexing",
            { turnId, content: searchableContent },
            0,
            `turn-index-${turnId}`
          )
        )
        .catch(() => {});
    }

    return turnId;
  } catch (err) {
    logger.warn("Failed to persist conversation turn into database", { error: String(err) });
    return null;
  }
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
  const { userId, currentMessage, currentSessionId, limit = 3 } = input;

  const defaultThreshold = Number(process.env.CROSS_SESSION_SIMILARITY_THRESHOLD) || 0.5;
  const relevanceThreshold = input.relevanceThreshold ?? defaultThreshold;

  const trimmed = currentMessage.trim();
  if (!trimmed) return [];

  const embeddingService = getEmbeddingService();
  let queryVector: number[] | null = null;
  try {
    queryVector = await embeddingService.generateEmbedding(trimmed);
  } catch (err) {
    logger.warn("Query vector embedding generation failed, proceeding to keyword search", {
      error: String(err),
    });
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

    // 1A. Primary: Native pgvector <=> operator via HNSW-friendly CTE (single sort key in inner query)
    try {
      const nativeVectorSql = `
        WITH hnsw_candidates AS (
          SELECT
            ct.id,
            ct.user_id,
            ct.session_id,
            ct.user_message_id,
            ct.assistant_message_id,
            ct.status,
            ct.embedding_model,
            ct.created_at,
            (ct.embedding_vec <=> $1::float8[]::vector) AS similarity_distance
          FROM public.conversation_turns ct
          WHERE ct.embedding_vec IS NOT NULL
          ORDER BY ct.embedding_vec <=> $1::float8[]::vector
          LIMIT ($5::int * 8)
        )
        SELECT
          ct.id AS "turnId",
          ct.session_id AS "sessionId",
          s.title AS "sessionTitle",
          um.content AS "userContent",
          am.content AS "assistantContent",
          um.created_at AS "userCreatedAt",
          am.created_at AS "assistantCreatedAt",
          ct.created_at AS "createdAt",
          ct.similarity_distance AS "similarityDistance"
        FROM hnsw_candidates ct
        JOIN public.sessions s ON s.id = ct.session_id
        JOIN public.messages um ON um.id = ct.user_message_id
        JOIN public.messages am ON am.id = ct.assistant_message_id
        WHERE ct.user_id = $2
          AND ct.status = 'completed'
          AND ct.embedding_model = $3
          ${sessionFilter}
          AND ct.similarity_distance <= $4
        ORDER BY "similarityDistance" ASC, ct.created_at DESC, ct.id ASC
        LIMIT $5
      `;

      const nativeResult = await query<CrossSessionTurnExcerpt>(nativeVectorSql, params);
      if (nativeResult.rows.length > 0) {
        return nativeResult.rows.map((r) => ({ ...r, retrievalMethod: "native_vector" }));
      }
    } catch (nativeErr) {
      logger.warn("Native pgvector search failed, proceeding to controlled custom fallback", {
        error: String(nativeErr),
      });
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
      logger.warn("Custom float8 fallback vector search failed", { error: String(fallbackErr) });
    }
  }

  // 2. Keyword / Full-Text Search Fallback (GIN index-compatible websearch_to_tsquery + to_tsquery)
  const keywords = trimmed
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter((w) => w.length >= 3);

  if (keywords.length === 0) return [];

  const orQuery = keywords.join(" | ");
  const params: unknown[] = [userId, orQuery, trimmed, limit];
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
          OR to_tsvector('english', ct.searchable_content) @@ websearch_to_tsquery('english', $3)
        )
      ORDER BY rank DESC, ct.created_at DESC, ct.id ASC
      LIMIT $4
    `;

    const ftsResult = await query<CrossSessionTurnExcerpt>(ftsSql, params);
    return ftsResult.rows.map((r) => ({ ...r, retrievalMethod: "keyword" }));
  } catch (err) {
    logger.warn("Keyword fallback search failed", { error: String(err) });
    return [];
  }
}
