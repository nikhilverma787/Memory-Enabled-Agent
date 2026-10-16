import { z } from "zod";
import { query } from "@/lib/db/client";
import { getEmbeddingService } from "@/lib/retrieval/embeddings";
import {
  createMemoryForUser,
  listMemoriesForUser,
  supersedeMemoryForUser,
} from "@/lib/db/queries/memories";
import { logger } from "@/lib/observability/logger";
import { getLLMRouter, LLMRouter } from "@/lib/llm/router";
import { getEnv } from "@/lib/env";

export const MEMORY_CONFIDENCE_THRESHOLD = 0.7;

const ExtractedFactSchema = z.object({
  key: z.string().trim().min(1),
  value: z.string().trim().min(1),
  category: z.enum(["global", "contextual"]).catch("global"),
  confidence: z.coerce.number().min(0).max(1),
  evidence_quote: z.string().trim().min(3),
  is_correction: z.boolean().optional().default(false),
});

const ExtractedFactsResponseSchema = z.object({
  facts: z.array(ExtractedFactSchema),
});

export interface InlineMemoryExtractionInput {
  userId: string;
  sessionId: string;
  userMessage: string;
  assistantMessage?: string;
  router?: LLMRouter;
  throwOnError?: boolean;
}

export interface ExtractedMemoryItem {
  content: string;
  key: string;
  category: "global" | "contextual";
  confidence: number;
  evidenceQuote?: string;
  isCorrection: boolean;
}

const CLOSED_MEMORY_KEYS = new Set([
  "pref_database",
  "pref_cache",
  "pref_programming_language",
  "pref_framework",
  "pref_cloud",
  "pref_response_style",
  "pref_editor",
  "project_constraint",
  "user_role",
  "user_goal",
]);

const MULTI_VALUE_BASE_KEYS = new Set([
  "pref_database",
  "pref_cache",
  "pref_programming_language",
  "pref_framework",
  "pref_cloud",
  "project_constraint",
]);

function deriveValueSlug(content: string): string {
  return content
    .toLowerCase()
    .replace(/^user preference(?:\s*\(updated\))?:\s*/i, "")
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_|_$/g, "")
    .slice(0, 24);
}

function normalizeExtractedKey(rawKeyInput: string): string {
  const rawKey = rawKeyInput.trim().toLowerCase();
  const colonIdx = rawKey.indexOf(":");
  if (colonIdx > 0) {
    const base = rawKey.slice(0, colonIdx);
    const suffix = rawKey
      .slice(colonIdx + 1)
      .replace(/[^a-z0-9_]/g, "_")
      .replace(/^_|_$/g, "")
      .slice(0, 28);
    if (CLOSED_MEMORY_KEYS.has(base) && suffix.length > 0) {
      return `${base}:${suffix}`;
    }
  }
  const normalizedSuffix = rawKey
    .replace(/^(?:fact_)+/, "")
    .replace(/[^a-z0-9_]/g, "_")
    .replace(/^_|_$/g, "")
    .slice(0, 32);
  return CLOSED_MEMORY_KEYS.has(rawKey) ? rawKey : `fact_${normalizedSuffix || "general"}`;
}

function isGroundedInUserMessage(userMessage: string, evidenceQuote?: string): boolean {
  if (!evidenceQuote || evidenceQuote.trim().length < 3) return false;
  const normalizedUser = userMessage.toLowerCase();
  const normalizedQuote = evidenceQuote.trim().toLowerCase();
  if (normalizedUser.includes(normalizedQuote)) return true;

  const quoteWords = normalizedQuote.split(/\s+/).filter((w) => w.length >= 3);
  if (quoteWords.length === 0) return false;
  const hits = quoteWords.filter((w) => normalizedUser.includes(w)).length;
  return hits / quoteWords.length >= 0.6;
}

/**
 * Structured LLM-based memory extractor with confidence gating (>= 0.70).
 */
export async function extractFactsWithLLM(
  userMessage: string,
  assistantMessage: string | undefined,
  router?: LLMRouter,
  throwOnError = false
): Promise<ExtractedMemoryItem[] | null> {
  const trimmed = userMessage.trim();
  if (!trimmed) return [];

  const env = getEnv();
  if (!router && env.LLM_PROVIDER === "mock") {
    return null;
  }

  const llmRouter = router || getLLMRouter();
  const systemPrompt = `You extract durable user facts, preferences, and corrections from a conversation turn.
Return ONLY valid JSON matching:
{
  "facts": [
    {
      "key": "<one of: pref_database, pref_cache, pref_programming_language, pref_framework, pref_cloud, pref_response_style, pref_editor, project_constraint, user_role, user_goal, or snake_case suffix for fact_* >",
      "value": "<concise standalone factual statement>",
      "category": "global" | "contextual",
      "confidence": <number 0.0 to 1.0>,
      "evidence_quote": "<exact phrase from user message>",
      "is_correction": <boolean>
    }
  ]
}
Only extract durable facts or explicit preferences/corrections. Return {"facts": []} for questions, greetings, or transient tasks.`;

  try {
    let lastError: unknown = null;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const res = await llmRouter.generate({
          messages: [
            { role: "system", content: systemPrompt },
            {
              role: "user",
              content: `User message: ${trimmed}\n${assistantMessage ? `Assistant reply: ${assistantMessage.slice(0, 500)}` : ""}`,
            },
          ],
          temperature: 0,
          maxOutputTokens: 500,
          responseFormat: { type: "json_object" },
        });

        const jsonMatch = res.content.match(/\{[\s\S]*\}/);
        if (!jsonMatch) {
          throw new Error("LLM memory extraction returned non-JSON response");
        }

        const parsed = ExtractedFactsResponseSchema.parse(JSON.parse(jsonMatch[0]));
        const results: ExtractedMemoryItem[] = [];
        for (const f of parsed.facts) {
          if (f.confidence < MEMORY_CONFIDENCE_THRESHOLD) continue;
          if (!isGroundedInUserMessage(trimmed, f.evidence_quote)) continue;

          const key = normalizeExtractedKey(f.key);

          results.push({
            content: f.value,
            key,
            category: f.category,
            confidence: f.confidence,
            evidenceQuote: f.evidence_quote,
            isCorrection: f.is_correction,
          });
        }
        return results;
      } catch (attemptErr) {
        lastError = attemptErr;
      }
    }
    throw lastError;
  } catch (err) {
    if (throwOnError) {
      throw err;
    }
    logger.warn("LLM memory extraction failed in best-effort mode, falling back to heuristic", {
      error: String(err),
    });
    return null;
  }
}

/**
 * Deterministic whole-word heuristic pre-filter for offline/mock environments.
 * Uses strict word-boundary checks so words like "feedback" or "reactive" never collide.
 */
export function extractDurableFacts(userText: string): ExtractedMemoryItem[] {
  const items: ExtractedMemoryItem[] = [];
  const text = userText.trim();
  if (!text) return items;

  const correctionPatterns = [
    /(?:i switched to|i changed to|switched from \w+ to)\s+([a-zA-Z0-9_.\-#+ ]+)/i,
    /(?:actually,? use|instead of [a-zA-Z0-9_.\-#+ ]+,? use)\s+([a-zA-Z0-9_.\-#+ ]+)/i,
    /(?:correction:?|update:?)\s+(?:i am using|use|my stack is)\s+([a-zA-Z0-9_.\-#+ ]+)/i,
  ];

  for (const pattern of correctionPatterns) {
    const match = text.match(pattern);
    if (match && match[1]) {
      const val = match[1].trim().replace(/[.,;]$/, "");
      if (val.length > 2 && val.length < 100) {
        const key = deriveLogicalKey(val);
        items.push({
          content: `User preference (updated): ${val}`,
          key,
          category: "global",
          confidence: 0.9,
          evidenceQuote: match[0],
          isCorrection: true,
        });
      }
    }
  }

  const preferencePatterns = [
    /(?:i always prefer|i prefer|my preference is|always use|prefer)\s+([a-zA-Z0-9_.\-#+ ]+)/i,
    /(?:i work with|i am using|my stack is|i code in|we are using|we use|our team uses)\s+([a-zA-Z0-9_.\-#+ ]+)/i,
    /(?:my preferred cloud provider is)\s+([a-zA-Z0-9_.\-#+ ]+)/i,
    /(?:remember that|note that|keep in mind)\s+([a-zA-Z0-9_.\-#+ ,]+)/i,
  ];

  for (const pattern of preferencePatterns) {
    const match = text.match(pattern);
    if (match && match[1]) {
      const val = match[1].trim().replace(/[.,;]$/, "");
      if (val.length > 2 && val.length < 100) {
        const key = deriveLogicalKey(val);
        if (!items.some((i) => i.key === key)) {
          items.push({
            content: `User preference: ${val}`,
            key,
            category: "global",
            confidence: 0.85,
            evidenceQuote: match[0],
            isCorrection: false,
          });
        }
      }
    }
  }

  return items;
}

function deriveLogicalKey(snippet: string): string {
  const lower = snippet.toLowerCase();
  if (/\b(redis|memcached|valkey)\b/.test(lower)) {
    return "pref_cache";
  }
  if (/\b(postgres|postgresql|mysql|sqlite|mongodb|database|databases|db)\b/.test(lower)) {
    return "pref_database";
  }
  if (/\b(typescript|javascript|python|golang|go|rust|kotlin|java|ruby|language)\b/.test(lower)) {
    return "pref_programming_language";
  }
  if (/\b(react|nextjs|next\.js|vue|svelte|angular|django|rails|express|framework)\b/.test(lower)) {
    return "pref_framework";
  }
  if (/\b(aws|gcp|azure|cloud|cloudflare|vercel)\b/.test(lower)) {
    return "pref_cloud";
  }
  return `pref_${lower
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_|_$/g, "")
    .slice(0, 30)}`;
}

/**
 * Extracts and updates memories using LLM structured extraction (with whole-word heuristic fallback in mock mode),
 * enforces confidence >= 0.70, and supersedes outdated memories with the same key.
 */
export async function extractAndSaveMemoriesInline(
  input: InlineMemoryExtractionInput
): Promise<void> {
  const { userId, sessionId, userMessage, assistantMessage, router, throwOnError = false } = input;

  try {
    const llmFacts = await extractFactsWithLLM(userMessage, assistantMessage, router, throwOnError);
    const facts = (llmFacts !== null ? llmFacts : extractDurableFacts(userMessage)).filter(
      (f) => f.confidence >= MEMORY_CONFIDENCE_THRESHOLD
    );
    if (facts.length === 0) return;

    const embeddingService = getEmbeddingService();
    const expectedDims = embeddingService.getDimensions();
    const currentModel = embeddingService.getModelName?.() || null;

    const hasAdditiveCue = /\b(also|in addition|as well|alongside|besides)\b/i.test(userMessage);

    for (const fact of facts) {
      try {
        let resolvedKey = fact.key;
        let existingActive = await listMemoriesForUser(userId, {
          status: "active",
          key: resolvedKey,
        });

        let targetMemoryId: string | null = null;
        let precomputedVector: number[] | null = null;

        if (
          existingActive.length > 0 &&
          !fact.isCorrection &&
          hasAdditiveCue &&
          MULTI_VALUE_BASE_KEYS.has(resolvedKey) &&
          existingActive[0].content !== fact.content
        ) {
          // Additive multi-valued preference (e.g. "I also code in Python"): preserve both!
          const valueSlug = deriveValueSlug(fact.content);
          if (valueSlug) {
            resolvedKey = `${resolvedKey}:${valueSlug}`;
            existingActive = await listMemoriesForUser(userId, {
              status: "active",
              key: resolvedKey,
            });
          }
        }

        if (existingActive.length > 0) {
          if (existingActive[0].content === fact.content) {
            continue;
          }

          // Guard stronger active memories against weaker non-correction extractions
          const existingConfidence = existingActive[0].confidence ?? 1.0;
          if (!fact.isCorrection && fact.confidence + 0.05 < existingConfidence) {
            continue;
          }

          const superseded = await supersedeMemoryForUser(
            userId,
            existingActive[0].id,
            fact.content,
            fact.category,
            resolvedKey,
            fact.confidence,
            undefined,
            {
              provenance: "extraction",
              sourceEvidence: fact.evidenceQuote || null,
              tainted: false,
              confirmed: true,
            }
          );
          if (superseded) {
            targetMemoryId = superseded.id;
            logger.info("Superseded outdated memory with corrected fact", {
              userId,
              key: resolvedKey,
              oldId: existingActive[0].id,
              newId: superseded.id,
            });
          }
        } else {
          const exactExisting = await query<{ id: string }>(
            `SELECT id FROM public.memories
             WHERE user_id = $1 AND status = 'active' AND md5(content) = md5($2)
             LIMIT 1`,
            [userId, fact.content]
          );
          if (exactExisting.rows.length > 0) {
            continue;
          }

          // Semantic near-duplicate deduplication for free-form fact_* keys (dist <= 0.15)
          if (resolvedKey.startsWith("fact_")) {
            try {
              const candidateVec = await embeddingService.generateEmbedding(fact.content);
              if (candidateVec && candidateVec.length === expectedDims) {
                precomputedVector = candidateVec;
                const vectorStr = `[${candidateVec.join(",")}]`;
                const dupRes = await query<{ id: string; content: string; confidence: number }>(
                  `SELECT id, content, confidence
                   FROM public.memories
                   WHERE user_id = $1
                     AND status = 'active'
                     AND embedding_vec IS NOT NULL
                     AND ($3::text IS NULL OR embedding_model IS NULL OR embedding_model = $3)
                     AND (embedding_vec <=> $2::vector) <= 0.15
                   ORDER BY (embedding_vec <=> $2::vector) ASC
                   LIMIT 1`,
                  [userId, vectorStr, currentModel]
                );
                if (dupRes.rows.length > 0) {
                  if (dupRes.rows[0].content === fact.content) continue;
                  if (
                    !fact.isCorrection &&
                    fact.confidence + 0.05 < (dupRes.rows[0].confidence ?? 1.0)
                  ) {
                    continue;
                  }
                  const supersededDup = await supersedeMemoryForUser(
                    userId,
                    dupRes.rows[0].id,
                    fact.content,
                    fact.category,
                    resolvedKey,
                    fact.confidence,
                    undefined,
                    {
                      provenance: "extraction",
                      sourceEvidence: fact.evidenceQuote || null,
                      tainted: false,
                      confirmed: true,
                    }
                  );
                  if (supersededDup) {
                    targetMemoryId = supersededDup.id;
                  }
                }
              }
            } catch {
              // Non-fatal semantic dedup check
            }
          }

          if (!targetMemoryId) {
            const created = await createMemoryForUser(userId, fact.content, {
              category: fact.category,
              key: resolvedKey,
              sourceSessionId: sessionId,
              confidence: fact.confidence,
              provenance: "extraction",
              sourceEvidence: fact.evidenceQuote || null,
              tainted: false,
              confirmed: true,
            });
            targetMemoryId = created.id;
            logger.info("Created new user memory", {
              userId,
              key: resolvedKey,
              memoryId: created.id,
              confidence: fact.confidence,
            });
          }
        }

        if (targetMemoryId) {
          try {
            const vector =
              precomputedVector || (await embeddingService.generateEmbedding(fact.content));
            if (vector && vector.length === expectedDims) {
              const vectorStr = `[${vector.join(",")}]`;
              await query(
                `UPDATE public.memories
                 SET embedding = $2, embedding_vec = $3::vector, embedding_model = $4, updated_at = now()
                 WHERE id = $1`,
                [targetMemoryId, vector, vectorStr, currentModel]
              );
            }
          } catch (embedErr) {
            logger.warn("Embedding generation failed for memory, preserved text-only", {
              memoryId: targetMemoryId,
              error: String(embedErr),
            });
          }
        }
      } catch (itemErr: unknown) {
        if (
          itemErr instanceof Error &&
          "code" in itemErr &&
          (itemErr as { code: string }).code === "23505"
        ) {
          logger.debug("Memory key collision during extraction, safely skipped", { key: fact.key });
        } else if (throwOnError) {
          throw itemErr;
        } else {
          logger.warn("Failed to save individual extracted memory", {
            key: fact.key,
            error: String(itemErr),
          });
        }
      }
    }
  } catch (err) {
    if (throwOnError) {
      throw err;
    }
    logger.warn("Memory extraction encountered non-fatal error", {
      userId,
      sessionId,
      error: String(err),
    });
  }
}
