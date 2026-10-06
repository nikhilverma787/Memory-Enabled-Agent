import { LLMProvider } from "./types";
import { MockLLMProvider } from "./providers/mock";
import { OpenAICompatibleProvider } from "./providers/primary";
import { FallbackLLMProvider } from "./providers/fallback";
import { getEnv } from "@/lib/env";

export class ProviderRegistry {
  private providers: Map<string, LLMProvider> = new Map();

  constructor() {
    this.registerDefaults();
  }

  private registerDefaults() {
    const env = getEnv();

    // Register mock provider
    const mock = new MockLLMProvider({ id: "mock" });
    this.register(mock);

    // Register primary OpenAI-compatible provider
    const primary = new OpenAICompatibleProvider({
      id: "openai",
      apiKey: env.LLM_API_KEY,
      baseUrl: env.LLM_BASE_URL,
      defaultModel: env.LLM_MODEL,
      timeoutMs: env.LLM_TIMEOUT_MS,
    });
    this.register(primary);

    // Register local Ollama provider (OpenAI-compatible endpoint)
    const ollama = new OpenAICompatibleProvider({
      id: "ollama",
      apiKey: env.LLM_API_KEY || "ollama",
      baseUrl: env.LLM_BASE_URL || "http://localhost:11434/v1",
      defaultModel: env.LLM_MODEL || "llama3.1",
      timeoutMs: env.LLM_TIMEOUT_MS,
    });
    this.register(ollama);

    // Register fallback provider
    const fallback = new FallbackLLMProvider({
      id: "fallback",
      timeoutMs: env.LLM_TIMEOUT_MS,
    });
    this.register(fallback);
  }

  public register(provider: LLMProvider) {
    this.providers.set(provider.id, provider);
  }

  public get(id: string): LLMProvider | undefined {
    return this.providers.get(id);
  }

  public has(id: string): boolean {
    return this.providers.has(id);
  }

  public getAll(): LLMProvider[] {
    return Array.from(this.providers.values());
  }
}

let defaultRegistry: ProviderRegistry | null = null;

export function getProviderRegistry(): ProviderRegistry {
  if (!defaultRegistry) {
    defaultRegistry = new ProviderRegistry();
  }
  return defaultRegistry;
}
