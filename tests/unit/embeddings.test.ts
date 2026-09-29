import { describe, it, expect } from "vitest";
import { MockEmbeddingProvider, NoneEmbeddingProvider } from "@/lib/retrieval/embeddings";

describe("Embedding Services & Dimension Validation", () => {
  it("should generate 1536-dimensional unit vectors with the mock embedding provider", async () => {
    const provider = new MockEmbeddingProvider(1536);
    expect(provider.getDimensions()).toBe(1536);

    const vector = await provider.generateEmbedding("Next.js with PostgreSQL connection pooling");
    expect(vector).not.toBeNull();
    expect(vector?.length).toBe(1536);

    // Verify unit length normalization: sqrt(sum(v_i^2)) ≈ 1.0
    let sumSq = 0;
    for (const val of vector!) {
      sumSq += val * val;
    }
    const norm = Math.sqrt(sumSq);
    expect(norm).toBeCloseTo(1.0, 4);
  });

  it("should return identical cached vectors for unchanged text without recomputing", async () => {
    const provider = new MockEmbeddingProvider(1536);
    const text = "Caching test for unchanged prompt text";

    const v1 = await provider.generateEmbedding(text);
    const v2 = await provider.generateEmbedding(text);

    expect(v1).toBe(v2); // Exact same object reference from in-memory cache
  });

  it("should return null gracefully for NoneEmbeddingProvider or empty text", async () => {
    const noneProvider = new NoneEmbeddingProvider();
    expect(await noneProvider.generateEmbedding()).toBeNull();

    const mockProvider = new MockEmbeddingProvider(1536);
    expect(await mockProvider.generateEmbedding("   ")).toBeNull();
  });
});
