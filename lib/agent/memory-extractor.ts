import { query } from "@/lib/db/client";
import { getEmbeddingService } from "@/lib/retrieval/embeddings";
import {
  createMemoryForUser,
  listMemoriesForUser,
  supersedeMemoryForUser,
} from "@/lib/db/queries/memories";
import { logger } from "@/lib/observability/logger";

export interface InlineMemoryExtractionInput {
  userId: string;
  sessionId: string;
  userMessage: string;
  assistantMessage?: string;
}

export interface ExtractedMemoryItem {
  content: string;
  key: string;
  category: "global" | "contextual";
  isCorrection: boolean;
}

/**
 * Parses user text for durable preferences, stack choices, constraints, and corrections.
 */
export function extractDurableFacts(userText: string): ExtractedMemoryItem[] {
  const items: ExtractedMemoryItem[] = [];
  const text = userText.trim();
  if (!text) return items;

  // 1. Explicit Corrections (e.g., "I switched to PostgreSQL", "Actually use Python instead of Ruby")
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
          isCorrection: true,
        });
      }
    }
  }

  // 2. Preferences & Tech Stack Declarations
  const preferencePatterns = [
    /(?:i prefer|my preference is|always use|prefer)\s+([a-zA-Z0-9_.\-#+ ]+)/i,
    /(?:i work with|i am using|my stack is|i code in|we are using)\s+([a-zA-Z0-9_.\-#+ ]+)/i,
    /(?:remember that|note that|keep in mind)\s+([a-zA-Z0-9_.\-#+ ,]+)/i,
  ];

  for (const pattern of preferencePatterns) {
    const match = text.match(pattern);
    if (match && match[1]) {
      const val = match[1].trim().replace(/[.,;]$/, "");
      if (val.length > 2 && val.length < 100) {
        const key = deriveLogicalKey(val);
        // Avoid duplicate in same turn
        if (!items.some((i) => i.key === key)) {
          items.push({
            content: `User preference: ${val}`,
            key,
            category: "global",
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
  if (lower.includes("postgres") || lower.includes("mysql") || lower.includes("sqlite") || lower.includes("database") || lower.includes("db")) {
    return "pref_database";
  }
  if (lower.includes("typescript") || lower.includes("python") || lower.includes("golang") || lower.includes("rust") || lower.includes("language")) {
    return "pref_programming_language";
  }
  if (lower.includes("react") || lower.includes("next") || lower.includes("vue") || lower.includes("svelte") || lower.includes("framework")) {
    return "pref_framework";
  }
  return `pref_${lower.replace(/[^a-z0-9]/g, "_").slice(0, 30)}`;
}

/**
 * Extracts and updates memories inline in a safe, non-blocking manner.
 * Handles memory conflicts by superseding existing memories with the same key.
 */
export async function extractAndSaveMemoriesInline(
  input: InlineMemoryExtractionInput
): Promise<void> {
  const { userId, sessionId, userMessage } = input;

  try {
    const facts = extractDurableFacts(userMessage);
    if (facts.length === 0) return;

    const embeddingService = getEmbeddingService();

    for (const fact of facts) {
      try {
        // Check if an active memory with this key exists for the user
        const existingActive = await listMemoriesForUser(userId, {
          status: "active",
          key: fact.key,
        });

        let targetMemoryId: string | null = null;

        if (existingActive.length > 0) {
          // If content is identical, skip to avoid redundant churn
          if (existingActive[0].content === fact.content) {
            continue;
          }

          // Atomically supersede the existing conflicting memory
          const superseded = await supersedeMemoryForUser(
            userId,
            existingActive[0].id,
            fact.content,
            fact.category,
            null,
            fact.key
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
          // Create brand new memory
          const created = await createMemoryForUser(userId, fact.content, {
            category: fact.category,
            key: fact.key,
            sourceSessionId: sessionId,
          });
          targetMemoryId = created.id;
          logger.info("Created new user memory inline", {
            userId,
            key: fact.key,
            memoryId: created.id,
          });
        }

        // Generate and update vector embedding if memory was created or superseded
        if (targetMemoryId) {
          try {
            const vector = await embeddingService.generateEmbedding(fact.content);
            if (vector && vector.length === 1536) {
              const vectorStr = `[${vector.join(",")}]`;
              await query(
                `UPDATE public.memories SET embedding = $2, embedding_vec = $3::vector, updated_at = now() WHERE id = $1`,
                [targetMemoryId, vector, vectorStr]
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
        // Unique constraint or concurrency race: safe ignore
        if (itemErr instanceof Error && "code" in itemErr && (itemErr as { code: string }).code === "23505") {
          logger.debug("Memory key collision during inline extraction, safely skipped", { key: fact.key });
        } else {
          logger.warn("Failed to save individual extracted memory", { key: fact.key, error: String(itemErr) });
        }
      }
    }
  } catch (err) {
    // Non-fatal: memory extraction failure must NEVER break the chat response
    logger.warn("Inline memory extraction encountered non-fatal error", {
      userId,
      sessionId,
      error: String(err),
    });
  }
}
