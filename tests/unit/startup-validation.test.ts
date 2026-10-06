import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { validateEmbeddingConfiguration } from "@/lib/retrieval/embeddings";

describe("Production Startup Validation Suite", () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    process.env = { ...originalEnv };
  });

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  it("should warn and return invalid when mock embedding provider is used in production", () => {
    (process.env as Record<string, string | undefined>).NODE_ENV = "production";
    process.env.EMBEDDING_PROVIDER = "mock";

    const result = validateEmbeddingConfiguration({ nodeEnv: "production", provider: "mock" });
    expect(result.valid).toBe(false);
    expect(result.provider).toBe("mock");
    expect(result.warning).toContain("mock' embedding provider is active in production");
  });

  it("should warn and return invalid when none embedding provider is used in production", () => {
    (process.env as Record<string, string | undefined>).NODE_ENV = "production";
    process.env.EMBEDDING_PROVIDER = "none";

    const result = validateEmbeddingConfiguration({ nodeEnv: "production", provider: "none" });
    expect(result.valid).toBe(false);
    expect(result.provider).toBe("none");
    expect(result.warning).toContain("none' embedding provider is active in production");
  });

  it("should warn when openai provider is selected in production without an API key", () => {
    (process.env as Record<string, string | undefined>).NODE_ENV = "production";
    process.env.EMBEDDING_PROVIDER = "openai";
    delete process.env.EMBEDDING_API_KEY;
    delete process.env.LLM_API_KEY;

    const result = validateEmbeddingConfiguration({
      nodeEnv: "production",
      provider: "openai",
      apiKey: "",
    });
    expect(result.valid).toBe(false);
    expect(result.warning).toContain("no API key configured");
  });

  it("should pass validation when openai provider is configured with an API key", () => {
    (process.env as Record<string, string | undefined>).NODE_ENV = "production";
    process.env.EMBEDDING_PROVIDER = "openai";
    process.env.EMBEDDING_API_KEY = "sk-valid-production-key";

    const result = validateEmbeddingConfiguration({
      nodeEnv: "production",
      provider: "openai",
      apiKey: "sk-valid-production-key",
    });
    expect(result.valid).toBe(true);
    expect(result.warning).toBeUndefined();
  });
});
