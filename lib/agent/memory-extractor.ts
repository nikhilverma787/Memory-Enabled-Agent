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
  "pref_programming_language",
  "pref_framework",
  "pref_cloud",
  "pref_response_style",
  "pref_editor",
  "project_constraint",
  "user_role",
  "user_goal",
]);

/**
 * Structured LLM-based memory extractor with confidence gating (>= 0.70).
 */
export async function extractFactsWithLLM(
  userMessage: string,
  assistantMessage: string | undefined,
  router?: LLMRouter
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
      "key": "<one of: pref_database, pref_programming_language, pref_framework, pref_cloud, pref_response_style, pref_editor, project_constraint, user_role, user_goal, or snake_case fact_* >",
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
    });

    const jsonMatch = res.content.match(/\{[\s\S]*\}/);
    if (!jsonMatch) return null;

    const parsed = JSON.parse(jsonMatch[0]) as {
      facts?: Array<{
        key?: string;
        value?: string;
        category?: string;
        confidence?: number;
        evidence_quote?: string;
        is_correction?: boolean;
      }>;
    };

    if (!Array.isArray(parsed.facts)) return null;

    const results: ExtractedMemoryItem[] = [];
    for (const f of parsed.facts) {
      const confidence = typeof f.confidence === "number" ? f.confidence : 0;
      if (confidence < MEMORY_CONFIDENCE_THRESHOLD) continue;
      const value = typeof f.value === "string" ? f.value.trim() : "";
      if (!value) continue;
      const rawKey = typeof f.key === "string" ? f.key.trim().toLowerCase() : "";
      const key = CLOSED_MEMORY_KEYS.has(rawKey)
        ? rawKey
        : `fact_${rawKey.replace(/[^a-z0-9_]/g, "_").slice(0, 32) || "general"}`;
      results.push({
        content: value,
        key,
        category: f.category === "contextual" ? "contextual" : "global",
        confidence: Math.max(0, Math.min(1, confidence)),
        evidenceQuote: typeof f.evidence_quote === "string" ? f.evidence_quote : undefined,
        isCorrection: Boolean(f.is_correction),
      });
    }
    return results;
  } catch (err) {
    logger.warn("LLM memory extraction failed, falling back to heuristic pre-filter", {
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
  if (/\b(postgres|postgresql|mysql|sqlite|mongodb|redis|database|databases|db)\b/.test(lower)) {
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
    const llmFacts = await extractFactsWithLLM(userMessage, assistantMessage, router);
    const facts = (llmFacts !== null ? llmFacts : extractDurableFacts(userMessage)).filter(
      (f) => f.confidence >= MEMORY_CONFIDENCE_THRESHOLD
    );
    if (facts.length === 0) return;

    const embeddingService = getEmbeddingService();
    const expectedDims = embeddingService.getDimensions();

    for (const fact of facts) {
      try {
        const existingActive = await listMemoriesForUser(userId, {
          status: "active",
          key: fact.key,
        });

        let targetMemoryId: string | null = null;

        if (existingActive.length > 0) {
          if (existingActive[0].content === fact.content) {
            continue;
          }

          const superseded = await supersedeMemoryForUser(
            userId,
            existingActive[0].id,
            fact.content,
            fact.category,
            fact.key,
            fact.confidence
          );
          if (superseded) {
            targetMemoryId = superseded.id;
            logger.info("Superseded outdated memory with corrected fact", {
              userId,
              key: fact.key,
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

          const created = await createMemoryForUser(userId, fact.content, {
            category: fact.category,
            key: fact.key,
            sourceSessionId: sessionId,
            confidence: fact.confidence,
          });
          targetMemoryId = created.id;
          logger.info("Created new user memory", {
            userId,
            key: fact.key,
            memoryId: created.id,
            confidence: fact.confidence,
          });
        }

        if (targetMemoryId) {
          try {
            const vector = await embeddingService.generateEmbedding(fact.content);
            if (vector && vector.length === expectedDims) {
              const vectorStr = `[${vector.join(",")}]`;
              await query(
                `UPDATE public.memories
                 SET embedding = $2, embedding_vec = $3::vector, embedding_model = $4, updated_at = now()
                 WHERE id = $1`,
                [targetMemoryId, vector, vectorStr, embeddingService.getModelName?.() || null]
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
