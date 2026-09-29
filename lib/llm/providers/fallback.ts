import { OpenAICompatibleProvider, OpenAICompatibleConfig } from "./primary";

export class FallbackLLMProvider extends OpenAICompatibleProvider {
  constructor(config: OpenAICompatibleConfig = {}) {
    super({
      id: config.id || "fallback-provider",
      apiKey: config.apiKey || process.env.LLM_FALLBACK_API_KEY || process.env.LLM_API_KEY,
      baseUrl: config.baseUrl || process.env.LLM_FALLBACK_BASE_URL || process.env.LLM_BASE_URL,
      defaultModel: config.defaultModel || process.env.LLM_FALLBACK_MODEL || "gpt-3.5-turbo",
      timeoutMs: config.timeoutMs || 20000,
    });
  }
}
