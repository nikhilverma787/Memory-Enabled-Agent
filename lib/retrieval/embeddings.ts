import crypto from "crypto";
import { getEnv } from "@/lib/env";
import { logger } from "@/lib/observability/logger";

export interface EmbeddingService {
  generateEmbedding(text: string): Promise<number[] | null>;
  getDimensions(): number;
  getModelName?(): string;
}

// LRU in-memory cache keyed on exact trimmed content hash
const embeddingCache = new Map<string, number[]>();
const MAX_CACHE_SIZE = 1000;

function getCacheKey(model: string, text: string): string {
  const hash = crypto.createHash("sha256").update(text.trim()).digest("hex");
  return `${model}:${hash}`;
}

export class OpenAIEmbeddingProvider implements EmbeddingService {
  private apiKey: string;
  private baseUrl: string;
  private model: string;
  private dimensions: number;

  constructor(apiKey?: string, baseUrl?: string, model?: string, dimensions?: number) {
    const env = getEnv();
    this.apiKey = apiKey || env.EMBEDDING_API_KEY || env.LLM_API_KEY || "";
    this.baseUrl = (
      baseUrl ||
      env.EMBEDDING_BASE_URL ||
      env.LLM_BASE_URL ||
      "https://api.openai.com/v1"
    ).replace(/\/+$/, "");
    this.model = model || env.EMBEDDING_MODEL;
    this.dimensions = dimensions || env.EMBEDDING_DIMENSIONS || 1536;
  }

  getDimensions(): number {
    return this.dimensions;
  }

  getModelName(): string {
    return this.model;
  }

  async generateEmbedding(text: string): Promise<number[] | null> {
    const trimmed = text.trim();
    if (!trimmed) return null;
    if (!this.apiKey) {
      logger.warn("OpenAIEmbeddingProvider: No API key configured. Skipping vector generation.");
      return null;
    }

    const cacheKey = getCacheKey(this.model, trimmed);
    const cached = embeddingCache.get(cacheKey);
    if (cached) {
      // Refresh LRU insertion order
      embeddingCache.delete(cacheKey);
      embeddingCache.set(cacheKey, cached);
      return cached;
    }

    try {
      const timeoutMs = parseInt(process.env.EMBEDDING_TIMEOUT_MS || "10000", 10);
      const res = await fetch(`${this.baseUrl}/embeddings`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${this.apiKey}`,
        },
        signal: AbortSignal.timeout(timeoutMs),
        body: JSON.stringify({
          model: this.model,
          input: trimmed.slice(0, 8000), // OpenAI max input length limit
          dimensions: this.dimensions,
        }),
      });

      if (!res.ok) {
        const errorText = await res.text();
        logger.warn("OpenAI embedding failed", { status: res.status, errorText });
        return null;
      }

      const data = await res.json();
      const embedding = data?.data?.[0]?.embedding;
      if (Array.isArray(embedding) && embedding.length === this.dimensions) {
        if (embeddingCache.size >= MAX_CACHE_SIZE) {
          const firstKey = embeddingCache.keys().next().value;
          if (firstKey) embeddingCache.delete(firstKey);
        }
        embeddingCache.set(cacheKey, embedding);
        return embedding;
      }
      return null;
    } catch (err) {
      logger.warn("Failed to generate OpenAI vector embedding", { error: String(err) });
      return null;
    }
  }
}

/**
 * Deterministic Semantic Mock Embedding Provider
 * Maps semantic concepts into 1536-dimensional unit vectors so integration tests
 * can verify semantic recall (e.g. Next.js + PostgreSQL) with 0 API cost.
 */
export class MockEmbeddingProvider implements EmbeddingService {
  private dimensions: number;

  constructor(dimensions = 1536) {
    this.dimensions = dimensions;
  }

  getDimensions(): number {
    return this.dimensions;
  }

  getModelName(): string {
    return getEnv().EMBEDDING_MODEL;
  }

  async generateEmbedding(text: string): Promise<number[] | null> {
    const trimmed = text.trim().toLowerCase();
    if (!trimmed) return null;

    const cacheKey = getCacheKey("mock", trimmed);
    const cached = embeddingCache.get(cacheKey);
    if (cached) return cached;

    const vector = new Array<number>(this.dimensions).fill(0);

    // Concept semantic clusters
    const conceptClusters: Record<string, number> = {
      next: 10,
      nextjs: 10,
      react: 10,
      frontend: 10,
      app: 10,
      postgres: 50,
      postgresql: 50,
      database: 50,
      sql: 50,
      connection: 80,
      pooling: 80,
      pool: 80,
      optimize: 80,
      optimization: 80,
      python: 120,
      csv: 120,
      benchmark: 150,
      performance: 150,
      rails: 200,
      ruby: 200,
      auth: 250,
      login: 250,
      security: 250,
    };

    let _matchedConcepts = 0;
    const words = trimmed.replace(/[^a-z0-9\s]/g, " ").split(/\s+/);

    for (const word of words) {
      const clusterOffset = conceptClusters[word];
      if (clusterOffset !== undefined) {
        _matchedConcepts++;
        for (let i = 0; i < 20; i++) {
          vector[clusterOffset + i] += 1.0;
        }
      }
    }

    // Add mild lexical background noise for other words
    for (const word of words) {
      let hash = 0;
      for (let i = 0; i < word.length; i++) {
        hash = (hash << 5) - hash + word.charCodeAt(i);
        hash |= 0;
      }
      const index = Math.abs(hash) % this.dimensions;
      vector[index] += 0.2;
    }

    // Normalize to unit length (norm = 1.0) for cosine distance
    let norm = 0;
    for (let i = 0; i < this.dimensions; i++) {
      norm += vector[i] * vector[i];
    }
    norm = Math.sqrt(norm);
    if (norm > 0) {
      for (let i = 0; i < this.dimensions; i++) {
        vector[i] /= norm;
      }
    } else {
      vector[0] = 1.0;
    }

    if (embeddingCache.size >= MAX_CACHE_SIZE) {
      const firstKey = embeddingCache.keys().next().value;
      if (firstKey) embeddingCache.delete(firstKey);
    }
    embeddingCache.set(cacheKey, vector);
    return vector;
  }
}

export class NoneEmbeddingProvider implements EmbeddingService {
  private dimensions: number;
  constructor(dimensions = 1536) {
    this.dimensions = dimensions;
  }
  getDimensions(): number {
    return this.dimensions;
  }
  getModelName(): string {
    return "none";
  }
  async generateEmbedding(): Promise<number[] | null> {
    return null;
  }
}

export async function verifyEmbeddingDimensionsMatchSchema(): Promise<{
  matches: boolean;
  configuredDimensions: number;
  schemaDimensions: number | null;
}> {
  const env = getEnv();
  const configuredDimensions = env.EMBEDDING_DIMENSIONS;
  try {
    const { query } = await import("@/lib/db/client");
    const res = await query<{ atttypmod: number }>(
      `SELECT a.atttypmod
       FROM pg_attribute a
       JOIN pg_class c ON c.oid = a.attrelid
       JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public'
         AND c.relname = 'conversation_turns'
         AND a.attname = 'embedding_vec'
         AND a.atttypmod > 0
       LIMIT 1`
    );
    const schemaDimensions = res.rows[0]?.atttypmod ?? null;
    const matches = schemaDimensions === null || schemaDimensions === configuredDimensions;
    if (!matches) {
      logger.warn("EMBEDDING_DIMENSIONS does not match DB vector(N) column dimension", {
        configuredDimensions,
        schemaDimensions,
      });
    }
    return { matches, configuredDimensions, schemaDimensions };
  } catch {
    return { matches: true, configuredDimensions, schemaDimensions: null };
  }
}

export function validateEmbeddingConfiguration(options?: {
  nodeEnv?: string;
  provider?: string;
  apiKey?: string;
}): { valid: boolean; provider: string; warning?: string } {
  const isProduction = (options?.nodeEnv ?? process.env.NODE_ENV) === "production";
  const provider = options?.provider ?? process.env.EMBEDDING_PROVIDER ?? "none";
  const apiKey = options?.apiKey ?? process.env.EMBEDDING_API_KEY ?? process.env.LLM_API_KEY;

  if (isProduction) {
    if (provider === "mock") {
      const warning =
        "CRITICAL CONFIGURATION WARNING: 'mock' embedding provider is active in production environment. Real semantic vector search is disabled.";
      logger.warn(warning);
      return { valid: false, provider, warning };
    }
    if (provider === "none") {
      const warning =
        "CRITICAL CONFIGURATION WARNING: 'none' embedding provider is active in production environment. Vector search will fallback exclusively to keyword matching.";
      logger.warn(warning);
      return { valid: false, provider, warning };
    }
    if (provider === "openai" && !apiKey) {
      const warning =
        "CONFIGURATION ERROR: 'openai' embedding provider selected in production but no API key configured. Vector search will be unavailable.";
      logger.error(warning);
      return { valid: false, provider, warning };
    }
  }

  return { valid: true, provider };
}

let activeEmbeddingService: EmbeddingService | null = null;

export function getEmbeddingService(): EmbeddingService {
  if (!activeEmbeddingService) {
    validateEmbeddingConfiguration();
    const env = getEnv();
    if (env.EMBEDDING_PROVIDER === "openai") {
      activeEmbeddingService = new OpenAIEmbeddingProvider();
    } else if (env.EMBEDDING_PROVIDER === "mock") {
      activeEmbeddingService = new MockEmbeddingProvider(env.EMBEDDING_DIMENSIONS);
    } else {
      activeEmbeddingService = new NoneEmbeddingProvider(env.EMBEDDING_DIMENSIONS);
    }
  }
  return activeEmbeddingService;
}

export function setEmbeddingServiceForTest(service: EmbeddingService | null): void {
  activeEmbeddingService = service;
}
