import { describe, it, expect, beforeEach } from "vitest";
import { LLMRouter } from "@/lib/llm/router";
import { ProviderRegistry } from "@/lib/llm/registry";
import { MockLLMProvider } from "@/lib/llm/providers/mock";

describe("LLM Router & Fallback Strategy", () => {
  let registry: ProviderRegistry;
  let mockPrimary: MockLLMProvider;
  let mockFallback: MockLLMProvider;
  let router: LLMRouter;

  beforeEach(() => {
    registry = new ProviderRegistry();
    mockPrimary = new MockLLMProvider({
      id: "mock-primary",
      defaultResponse: "Primary response",
    });
    mockFallback = new MockLLMProvider({
      id: "fallback",
      defaultResponse: "Fallback response",
    });

    registry.register(mockPrimary);
    registry.register(mockFallback);
    router = new LLMRouter(registry, {
      primaryProvider: "mock-primary",
      fallbackProviders: ["fallback"],
      enableFallback: true,
    });
  });

  it("should use primary provider when it succeeds", async () => {
    const result = await router.generate({
      messages: [{ role: "user", content: "Hello" }],
    });

    expect(result.content).toBe("Primary response");
    expect(result.provider).toBe("mock-primary");
    expect(result.attempts.length).toBe(1);
    expect(result.attempts[0].outcome).toBe("success");
  });

  it("should retry transient failures before falling back", async () => {
    // Simulate primary failing on attempt 1, succeeding on attempt 2
    mockPrimary.setOptions({
      failWithCode: "TIMEOUT",
      failUntilAttempt: 1,
      defaultResponse: "Recovered response",
    });

    const result = await router.generate({
      messages: [{ role: "user", content: "Retry test" }],
    });

    expect(result.content).toBe("Recovered response");
    expect(result.provider).toBe("mock-primary");
    expect(mockPrimary.getAttemptCount()).toBe(2);
  });

  it("should automatically fall back to fallback provider when primary fails", async () => {
    // Simulate primary always failing with SERVER_ERROR
    mockPrimary.setOptions({
      failWithCode: "SERVER_ERROR",
      failUntilAttempt: 10,
    });

    const result = await router.generate({
      messages: [{ role: "user", content: "Fallback test" }],
    });

    expect(result.content).toBe("Fallback response");
    expect(result.provider).toBe("fallback");
    expect(result.attempts.length).toBeGreaterThan(1);
  });
});
