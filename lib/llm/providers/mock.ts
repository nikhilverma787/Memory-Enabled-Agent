import { LLMProvider, GenerateInput, GenerateResult } from "../types";
import { ProviderError, ProviderErrorCode } from "../errors";

export interface MockProviderOptions {
  id?: string;
  defaultResponse?: string;
  simulateLatencyMs?: number;
  failWithCode?: ProviderErrorCode;
  failUntilAttempt?: number;
  customHandler?: (
    input: GenerateInput,
    attempt: number
  ) => Promise<GenerateResult | null> | GenerateResult | null;
  toolCalls?: Array<{
    id: string;
    type: "function";
    function: {
      name: string;
      arguments: string;
    };
  }>;
}

export class MockLLMProvider implements LLMProvider {
  public readonly id: string;
  private attemptCount = 0;
  private options: MockProviderOptions;

  constructor(options: MockProviderOptions = {}) {
    this.id = options.id || "mock-provider";
    this.options = options;
  }

  public setOptions(options: MockProviderOptions) {
    this.options = { ...this.options, ...options };
  }

  public getAttemptCount() {
    return this.attemptCount;
  }

  public resetAttemptCount() {
    this.attemptCount = 0;
  }

  async generate(input: GenerateInput): Promise<GenerateResult> {
    this.attemptCount++;
    const start = Date.now();

    if (this.options.simulateLatencyMs) {
      await new Promise<void>((resolve, reject) => {
        if (input.signal?.aborted) {
          reject(new ProviderError("Request aborted by client", "TIMEOUT", this.id, false, 499));
          return;
        }
        const timer = setTimeout(() => {
          input.signal?.removeEventListener("abort", onAbort);
          resolve();
        }, this.options.simulateLatencyMs);
        const onAbort = () => {
          clearTimeout(timer);
          reject(new ProviderError("Request aborted by client", "TIMEOUT", this.id, false, 499));
        };
        input.signal?.addEventListener("abort", onAbort, { once: true });
      });
    }

    if (input.signal?.aborted) {
      throw new ProviderError("Request aborted by client", "TIMEOUT", this.id, false, 499);
    }

    if (this.options.failWithCode) {
      if (!this.options.failUntilAttempt || this.attemptCount <= this.options.failUntilAttempt) {
        throw new ProviderError(
          `Simulated provider failure with code ${this.options.failWithCode}`,
          this.options.failWithCode,
          this.id,
          this.options.failWithCode === "TIMEOUT" ||
            this.options.failWithCode === "RATE_LIMIT" ||
            this.options.failWithCode === "SERVER_ERROR",
          500
        );
      }
    }

    if (this.options.customHandler) {
      const customRes = await this.options.customHandler(input, this.attemptCount);
      if (customRes) {
        return customRes;
      }
    }

    const lastMessage = input.messages[input.messages.length - 1];
    const userPrompt = lastMessage ? lastMessage.content : "";

    let content = this.options.defaultResponse || "";
    if (!content) {
      if (lastMessage?.role === "tool") {
        content = `Final Answer: Based on the tool output: ${userPrompt}`;
      } else if (userPrompt.startsWith("Observation:")) {
        content = `Final Answer: Based on the observation: ${userPrompt.replace(/^Observation:\s*/, "")}`;
      } else {
        content = `Mock response to: "${userPrompt}"`;
      }
    }

    if (
      input.onToken &&
      content &&
      (!this.options.toolCalls || this.options.toolCalls.length === 0)
    ) {
      const tokens = content.match(/\S+\s*/g) || [content];
      for (const tok of tokens) {
        if (input.signal?.aborted) {
          throw new ProviderError("Request aborted by client", "TIMEOUT", this.id, false, 499);
        }
        input.onToken(tok);
        await Promise.resolve();
      }
    }

    const inputTokens = Math.max(
      1,
      Math.round(input.messages.reduce((acc, m) => acc + m.content.length, 0) / 4)
    );
    const outputTokens = Math.max(1, Math.round(content.length / 4));

    return {
      content,
      provider: this.id,
      model: input.model || "mock-model",
      requestId: `mock-req-${Date.now()}`,
      usage: {
        inputTokens,
        outputTokens,
        totalTokens: inputTokens + outputTokens,
      },
      finishReason: "stop",
      latencyMs: Date.now() - start,
    };
  }
}
