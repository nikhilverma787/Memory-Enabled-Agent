import { query, withTransaction } from "@/lib/db/client";
import { getEmbeddingService } from "@/lib/retrieval/embeddings";

export type MemoryCategory = "global" | "contextual";
export type MemoryStatus = "active" | "superseded" | "deleted";

export interface Memory {
  id: string;
  user_id: string;
  source_session_id: string | null;
  key: string | null;
  category: MemoryCategory;
  content: string;
  embedding_model: string | null;
  status: MemoryStatus;
  confidence: number;
  expires_at: string | null;
  created_at: string;
  updated_at: string;
  retrieval_source?: "vector" | "fts";
}

export interface ListMemoriesOptions {
  status?: MemoryStatus;
  category?: MemoryCategory;
  key?: string | null;
  includeExpired?: boolean;
}

export interface CreateMemoryOptions {
  category?: MemoryCategory;
  sourceSessionId?: string;
  key?: string | null;
  confidence?: number;
  expiresAt?: string | null;
}

const STOP_WORDS = new Set([
  "the",
  "and",
  "for",
  "with",
  "about",
  "that",
  "this",
  "from",
  "have",
  "what",
  "when",
  "where",
  "which",
  "who",
  "why",
  "how",
  "can",
  "you",
  "tell",
  "give",
  "show",
  "help",
  "please",
  "some",
  "any",
  "all",
  "are",
  "was",
  "were",
  "been",
  "being",
  "does",
  "did",
  "doing",
  "will",
  "would",
  "should",
  "could",
  "might",
  "must",
]);

export function extractSearchKeywords(text: string): string[] {
  if (!text) return [];
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .split(/\s+/)
    .filter((w) => w.length >= 3 && !STOP_WORDS.has(w));
}

export async function listMemoriesForUser(
  userId: string,
  optionsOrStatus: MemoryStatus | ListMemoriesOptions = "active"
): Promise<Memory[]> {
  const options: ListMemoriesOptions =
    typeof optionsOrStatus === "string" ? { status: optionsOrStatus } : optionsOrStatus;

  const status = options.status || "active";
  const params: unknown[] = [userId, status];
  let sql = `
    SELECT id, user_id, source_session_id, key, category, content, embedding_model, status,
           confidence, expires_at, created_at, updated_at
    FROM public.memories
    WHERE user_id = $1 AND status = $2
  `;

  if (!options.includeExpired && status === "active") {
    sql += ` AND (expires_at IS NULL OR expires_at > now())`;
  }

  if (options.category) {
    params.push(options.category);
    sql += ` AND category = $${params.length}`;
  }

  if (options.key !== undefined) {
    if (options.key === null) {
      sql += ` AND key IS NULL`;
    } else {
      params.push(options.key);
      sql += ` AND key = $${params.length}`;
    }
  }

  sql += ` ORDER BY updated_at DESC, id ASC`;

  const result = await query<Memory>(sql, params);
  return result.rows;
}

export async function createMemoryForUser(
  userId: string,
  content: string,
  categoryOrOptions?: MemoryCategory | CreateMemoryOptions,
  legacySessionId?: string
): Promise<Memory> {
  let category: MemoryCategory = "global";
  let sourceSessionId: string | null = null;
  let key: string | null = null;
  let confidence = 1.0;
  let expiresAt: string | null = null;

  if (typeof categoryOrOptions === "string") {
    category = categoryOrOptions;
    sourceSessionId = legacySessionId || null;
  } else if (categoryOrOptions && typeof categoryOrOptions === "object") {
    category = categoryOrOptions.category || "global";
    sourceSessionId = categoryOrOptions.sourceSessionId || null;
    key = categoryOrOptions.key || null;
    if (typeof categoryOrOptions.confidence === "number") {
      confidence = Math.max(0, Math.min(1, categoryOrOptions.confidence));
    }
    expiresAt = categoryOrOptions.expiresAt || null;
  } else if (legacySessionId) {
    sourceSessionId = legacySessionId;
  }

  // Attempt to generate embedding vector
  let embeddingVector: number[] | null = null;
  let embeddingModelName: string | null = null;
  try {
    const embeddingService = getEmbeddingService();
    embeddingVector = await embeddingService.generateEmbedding(content);
    embeddingModelName = embeddingService.getModelName ? embeddingService.getModelName() : null;
  } catch {
    // Non-fatal if embedding generation fails during creation
  }

  const vectorSql = embeddingVector ? `[${embeddingVector.join(",")}]` : null;

  const result = await query<Memory>(
    `INSERT INTO public.memories (
       user_id, content, category, key, source_session_id, status, confidence, expires_at,
       embedding_model, embedding, embedding_vec
     )
     VALUES ($1, $2, $3, $4, $5, 'active', $6, $7, $8, $9, $10::vector)
     RETURNING id, user_id, source_session_id, key, category, content, embedding_model, status,
               confidence, expires_at, created_at, updated_at`,
    [
      userId,
      content,
      category,
      key,
      sourceSessionId,
      confidence,
      expiresAt,
      embeddingModelName,
      embeddingVector,
      vectorSql,
    ]
  );

  const created = result.rows[0];
  if (
    created &&
    !embeddingVector &&
    process.env.EMBEDDING_PROVIDER &&
    process.env.EMBEDDING_PROVIDER !== "none"
  ) {
    import("@/lib/jobs/queue")
      .then(({ enqueueBackgroundJob }) =>
        enqueueBackgroundJob(
          userId,
          "memory_indexing",
          { memoryId: created.id, content: created.content },
          0,
          `mem-index-${created.id}`
        )
      )
      .catch(() => {});
  }
  return created;
}

export async function updateMemoryForUser(
  userId: string,
  memoryId: string,
  updates: {
    content?: string;
    category?: MemoryCategory;
    status?: MemoryStatus;
    key?: string | null;
    confidence?: number;
    expiresAt?: string | null;
  }
): Promise<Memory | null> {
  const fields: string[] = [];
  const values: unknown[] = [memoryId, userId];
  let paramIndex = 3;

  if (updates.content !== undefined) {
    fields.push(`content = $${paramIndex++}`);
    values.push(updates.content);

    // Re-generate vector embedding if content updated
    try {
      const embeddingService = getEmbeddingService();
      const vector = await embeddingService.generateEmbedding(updates.content);
      if (vector) {
        fields.push(`embedding = $${paramIndex++}`);
        values.push(vector);
        fields.push(`embedding_vec = $${paramIndex++}::vector`);
        values.push(`[${vector.join(",")}]`);
      }
    } catch {
      // Non-fatal
    }
  }
  if (updates.category !== undefined) {
    fields.push(`category = $${paramIndex++}`);
    values.push(updates.category);
  }
  if (updates.key !== undefined) {
    fields.push(`key = $${paramIndex++}`);
    values.push(updates.key);
  }
  if (updates.status !== undefined) {
    fields.push(`status = $${paramIndex++}`);
    values.push(updates.status);
  }
  if (updates.confidence !== undefined) {
    fields.push(`confidence = $${paramIndex++}`);
    values.push(Math.max(0, Math.min(1, updates.confidence)));
  }
  if (updates.expiresAt !== undefined) {
    fields.push(`expires_at = $${paramIndex++}`);
    values.push(updates.expiresAt);
  }

  if (fields.length === 0) {
    const existing = await query<Memory>(
      `SELECT id, user_id, source_session_id, key, category, content, embedding_model, status,
              confidence, expires_at, created_at, updated_at
       FROM public.memories WHERE id = $1 AND user_id = $2 LIMIT 1`,
      [memoryId, userId]
    );
    return existing.rows[0] || null;
  }

  fields.push(`updated_at = now()`);

  const sql = `
    UPDATE public.memories
    SET ${fields.join(", ")}
    WHERE id = $1 AND user_id = $2
    RETURNING id, user_id, source_session_id, key, category, content, embedding_model, status,
              confidence, expires_at, created_at, updated_at
  `;

  const result = await query<Memory>(sql, values);
  return result.rows[0] || null;
}

export async function supersedeMemoryForUser(
  userId: string,
  memoryId: string,
  newContent: string,
  newCategory?: MemoryCategory,
  newKey?: string | null,
  confidence?: number,
  expiresAt?: string | null
): Promise<Memory | null> {
  return withTransaction(async (client) => {
    const existingRes = await client.query<Memory>(
      `SELECT id, user_id, source_session_id, key, category, content, embedding_model, status, confidence, expires_at
       FROM public.memories
       WHERE id = $1 AND user_id = $2 AND status = 'active'
       FOR UPDATE`,
      [memoryId, userId]
    );

    const existing = existingRes.rows[0];
    if (!existing) return null;

    // Mark previous version as superseded
    await client.query(
      `UPDATE public.memories
       SET status = 'superseded', updated_at = now()
       WHERE id = $1 AND user_id = $2`,
      [memoryId, userId]
    );

    const category = newCategory || existing.category;
    const key = newKey !== undefined ? newKey : existing.key;
    const resolvedConfidence = confidence !== undefined ? confidence : (existing.confidence ?? 1.0);
    const resolvedExpiresAt = expiresAt !== undefined ? expiresAt : existing.expires_at;

    // Insert replacement version
    const insertRes = await client.query<Memory>(
      `INSERT INTO public.memories (user_id, content, category, key, source_session_id, status, confidence, expires_at)
       VALUES ($1, $2, $3, $4, $5, 'active', $6, $7)
       RETURNING id, user_id, source_session_id, key, category, content, embedding_model, status, confidence, expires_at, created_at, updated_at`,
      [
        userId,
        newContent,
        category,
        key || null,
        existing.source_session_id || null,
        resolvedConfidence,
        resolvedExpiresAt,
      ]
    );

    return insertRes.rows[0];
  });
}

export async function deleteMemoryForUser(
  userId: string,
  memoryId: string,
  options?: { hardDelete?: boolean }
): Promise<boolean> {
  if (options?.hardDelete) {
    const result = await query(`DELETE FROM public.memories WHERE id = $1 AND user_id = $2`, [
      memoryId,
      userId,
    ]);
    return (result.rowCount ?? 0) > 0;
  }

  // Consistent soft deletion: set status = 'deleted'
  const result = await query(
    `UPDATE public.memories
     SET status = 'deleted', updated_at = now()
     WHERE id = $1 AND user_id = $2`,
    [memoryId, userId]
  );
  return (result.rowCount ?? 0) > 0;
}

/**
 * Searches active memories with hybrid search:
 * - Semantic vector cosine distance if query embedding is available
 * - Full-text search and keyword matching
 * Strictly excludes superseded, deleted, and expired memories.
 */
export async function searchUserMemories(
  userId: string,
  searchTerm: string,
  limit = 5,
  maxDistance = 0.55
): Promise<Memory[]> {
  const keywords = extractSearchKeywords(searchTerm);

  // Attempt vector embedding
  let queryVector: number[] | null = null;
  let currentModel: string | null = null;
  try {
    const embeddingService = getEmbeddingService();
    queryVector = await embeddingService.generateEmbedding(searchTerm);
    currentModel = embeddingService.getModelName?.() || null;
  } catch {
    queryVector = null;
  }

  if (queryVector) {
    const vectorStr = `[${queryVector.join(",")}]`;
    const res = await query<Memory>(
      `SELECT id, user_id, source_session_id, key, category, content, embedding_model, status,
              confidence, expires_at, created_at, updated_at,
              (1 - (embedding_vec <=> $2::vector)) AS rank
       FROM public.memories
       WHERE user_id = $1
         AND status = 'active'
         AND (expires_at IS NULL OR expires_at > now())
         AND embedding_vec IS NOT NULL
         AND ($5::text IS NULL OR embedding_model IS NULL OR embedding_model = $5)
         AND (embedding_vec <=> $2::vector) <= $4
       ORDER BY (embedding_vec <=> $2::vector) ASC, confidence DESC, updated_at DESC
       LIMIT $3`,
      [userId, vectorStr, limit, maxDistance, currentModel]
    );

    if (res.rows.length > 0) {
      return res.rows.map((r) => ({ ...r, retrieval_source: "vector" as const }));
    }
  }

  // Fallback to Full-Text and keyword search (both English + simple Unicode tokenization)
  if (keywords.length === 0) {
    return [];
  }

  const orQuery = keywords.join(" | ");
  const params: unknown[] = [userId, orQuery, keywords, limit, searchTerm.trim()];

  const result = await query<Memory>(
    `SELECT id, user_id, source_session_id, key, category, content, embedding_model, status,
            confidence, expires_at, created_at, updated_at,
            ts_rank(to_tsvector('english', content), to_tsquery('english', $2)) AS rank
     FROM public.memories
     WHERE user_id = $1
       AND status = 'active'
       AND (expires_at IS NULL OR expires_at > now())
       AND (
         to_tsvector('english', content) @@ to_tsquery('english', $2)
         OR to_tsvector('simple', content) @@ websearch_to_tsquery('simple', $5)
         OR EXISTS (
           SELECT 1 FROM unnest($3::text[]) AS kw
           WHERE content ILIKE '%' || kw || '%'
         )
       )
     ORDER BY rank DESC, confidence DESC, updated_at DESC, id ASC
     LIMIT $4`,
    params
  );
  return result.rows.map((r) => ({ ...r, retrieval_source: "fts" as const }));
}

export interface RetrieveMemoriesOptions {
  maxGlobal?: number;
  maxContextual?: number;
  maxDistance?: number;
}

/**
 * Hybrid (vector cosine similarity + FTS) memory retrieval for context assembly:
 * 1. Global memories: Stable preferences relevant to the user's prompt.
 * 2. Contextual memories: Topic-specific memories matching the prompt.
 *
 * Excludes superseded, deleted, and expired records.
 * Applies similarity distance threshold so unrelated memories are never injected.
 */
export async function retrieveRelevantMemoriesForContext(
  userId: string,
  userPrompt: string,
  options?: RetrieveMemoriesOptions
): Promise<Memory[]> {
  const maxGlobal = options?.maxGlobal ?? 3;
  const maxContextual = options?.maxContextual ?? 3;
  const maxDistance = options?.maxDistance ?? 0.55;

  const keywords = extractSearchKeywords(userPrompt);
  const orQuery = keywords.length > 0 ? keywords.join(" | ") : "";

  // Attempt semantic vector retrieval first
  let queryVector: number[] | null = null;
  let currentModel: string | null = null;
  try {
    const embeddingService = getEmbeddingService();
    queryVector = await embeddingService.generateEmbedding(userPrompt);
    currentModel = embeddingService.getModelName?.() || null;
  } catch {
    queryVector = null;
  }

  const vectorGlobal: Memory[] = [];
  const vectorContextual: Memory[] = [];

  if (queryVector) {
    const vectorStr = `[${queryVector.join(",")}]`;
    const vectorRows = await query<Memory & { dist: number }>(
      `(
         SELECT id, user_id, source_session_id, key, category, content, embedding_model, status,
                confidence, expires_at, created_at, updated_at,
                (embedding_vec <=> $2::vector) AS dist
         FROM public.memories
         WHERE user_id = $1
           AND status = 'active'
           AND (expires_at IS NULL OR expires_at > now())
           AND category = 'global'
           AND embedding_vec IS NOT NULL
           AND ($4::text IS NULL OR embedding_model IS NULL OR embedding_model = $4)
           AND (embedding_vec <=> $2::vector) <= $3
         ORDER BY (embedding_vec <=> $2::vector) ASC, confidence DESC, updated_at DESC
         LIMIT $5
       )
       UNION ALL
       (
         SELECT id, user_id, source_session_id, key, category, content, embedding_model, status,
                confidence, expires_at, created_at, updated_at,
                (embedding_vec <=> $2::vector) AS dist
         FROM public.memories
         WHERE user_id = $1
           AND status = 'active'
           AND (expires_at IS NULL OR expires_at > now())
           AND category = 'contextual'
           AND embedding_vec IS NOT NULL
           AND ($4::text IS NULL OR embedding_model IS NULL OR embedding_model = $4)
           AND (embedding_vec <=> $2::vector) <= $3
         ORDER BY (embedding_vec <=> $2::vector) ASC, confidence DESC, updated_at DESC
         LIMIT $6
       )`,
      [userId, vectorStr, maxDistance, currentModel, maxGlobal, maxContextual]
    );

    for (const row of vectorRows.rows) {
      const tagged: Memory = { ...row, retrieval_source: "vector" };
      if (row.category === "global" && vectorGlobal.length < maxGlobal) {
        vectorGlobal.push(tagged);
      } else if (row.category === "contextual" && vectorContextual.length < maxContextual) {
        vectorContextual.push(tagged);
      }
    }
  }

  let ftsGlobal: Memory[] = [];
  let ftsContextual: Memory[] = [];
  const trimmedPrompt = userPrompt.trim();

  if (keywords.length > 0) {
    const contextualRes = await query<Memory>(
      `SELECT id, user_id, source_session_id, key, category, content, embedding_model, status,
              confidence, expires_at, created_at, updated_at,
              ts_rank(to_tsvector('english', content), to_tsquery('english', $2)) AS rank
       FROM public.memories
       WHERE user_id = $1
         AND status = 'active'
         AND (expires_at IS NULL OR expires_at > now())
         AND category = 'contextual'
         AND (
           to_tsvector('english', content) @@ to_tsquery('english', $2)
           OR to_tsvector('simple', content) @@ websearch_to_tsquery('simple', $5)
           OR EXISTS (
             SELECT 1 FROM unnest($3::text[]) AS kw
             WHERE content ILIKE '%' || kw || '%'
           )
         )
       ORDER BY rank DESC, confidence DESC, updated_at DESC, id ASC
       LIMIT $4`,
      [userId, orQuery, keywords, maxContextual, trimmedPrompt]
    );
    ftsContextual = contextualRes.rows.map((r) => ({ ...r, retrieval_source: "fts" as const }));

    const globalRes = await query<Memory>(
      `SELECT id, user_id, source_session_id, key, category, content, embedding_model, status,
              confidence, expires_at, created_at, updated_at,
              ts_rank(to_tsvector('english', content), to_tsquery('english', $2)) AS rank
       FROM public.memories
       WHERE user_id = $1
         AND status = 'active'
         AND (expires_at IS NULL OR expires_at > now())
         AND category = 'global'
         AND (
           to_tsvector('english', content) @@ to_tsquery('english', $2)
           OR to_tsvector('simple', content) @@ websearch_to_tsquery('simple', $5)
           OR EXISTS (
             SELECT 1 FROM unnest($3::text[]) AS kw
             WHERE content ILIKE '%' || kw || '%'
           )
         )
       ORDER BY rank DESC, confidence DESC, updated_at DESC, id ASC
       LIMIT $4`,
      [userId, orQuery, keywords, maxGlobal, trimmedPrompt]
    );
    ftsGlobal = globalRes.rows.map((r) => ({ ...r, retrieval_source: "fts" as const }));
  }

  // Combine vector + FTS results, preserving caps per category and deduplicating
  const seenIds = new Set<string>();
  const combinedGlobals: Memory[] = [];
  for (const mem of [...vectorGlobal, ...ftsGlobal]) {
    if (!seenIds.has(mem.id) && combinedGlobals.length < maxGlobal) {
      seenIds.add(mem.id);
      combinedGlobals.push(mem);
    }
  }

  const combinedContextuals: Memory[] = [];
  for (const mem of [...vectorContextual, ...ftsContextual]) {
    if (!seenIds.has(mem.id) && combinedContextuals.length < maxContextual) {
      seenIds.add(mem.id);
      combinedContextuals.push(mem);
    }
  }

  return [...combinedGlobals, ...combinedContextuals];
}
