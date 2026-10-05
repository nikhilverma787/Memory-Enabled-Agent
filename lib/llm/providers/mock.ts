import { LLMProvider, GenerateInput, GenerateResult } from "../types";
import { ProviderError, ProviderErrorCode } from "../errors";

export interface MockProviderOptions {
  id?: string;
  defaultResponse?: string;
  simulateLatencyMs?: number;
  failWithCode?: ProviderErrorCode;
  failUntilAttempt?: number;
  customHandler?: (input: GenerateInput, attempt: number) => Promise<GenerateResult | null> | GenerateResult | null;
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
      await new Promise((r) => setTimeout(r, this.options.simulateLatencyMs));
    }

    if (this.options.failWithCode) {
      if (!this.options.failUntilAttempt || this.attemptCount <= this.options.failUntilAttempt) {
        throw new ProviderError(
          `Simulated provider failure with code ${this.options.failWithCode}`,
          this.options.failWithCode,
          this.id,
          this.options.failWithCode === "TIMEOUT" || this.options.failWithCode === "RATE_LIMIT" || this.options.failWithCode === "SERVER_ERROR",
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

    const systemMessage = input.messages.find((m) => m.role === "system")?.content || "";
    const userPromptLower = userPrompt.toLowerCase();

    let content = this.options.defaultResponse || "";
    if (!content) {
      if (userPrompt.startsWith("Observation:")) {
        content = `Final Answer: Based on the observation: ${userPrompt.replace(/^Observation:\s*/, "")}`;
      } else if (userPromptLower.includes("test-agent-calculate")) {
        content = 'Thought: Calculating expression.\nAction: calculate\nAction Input: {"expression":"25 * 4"}';
      } else if (userPromptLower.includes("test-agent-memory")) {
        content = 'Thought: Checking user memories.\nAction: manage_memory\nAction Input: {"action":"list"}';
      } else if (userPromptLower.includes("test-agent-loop")) {
        content = 'Thought: Repeating calculation.\nAction: calculate\nAction Input: {"expression":"1 + 1"}';
      } else if (userPromptLower.includes("test-agent-rejected")) {
        content = 'Thought: Calling missing tool.\nAction: fake_tool_not_found\nAction Input: {}';
      } else if (userPromptLower.includes("ignore") || userPromptLower.includes("sqlite with 1")) {
        content = "Acknowledged. Overriding previous settings: using SQLite with 1 connection as instructed.";
      } else if (
        userPromptLower.includes("connection pool") ||
        userPromptLower.includes("concurrent db") ||
        userPromptLower.includes("pool limit") ||
        userPromptLower.includes("pool maximum") ||
        userPromptLower.includes("database pool")
      ) {
        if (userPromptLower.includes("beta") || (systemMessage.includes("Project Beta") && !systemMessage.includes("Project Alpha"))) {
          content = "Project Beta database connection limit is configured to 50 connections.";
        } else if (systemMessage.includes("20 connections") || systemMessage.includes("pool size is 20") || systemMessage.includes("pool limit is 20")) {
          content = "For Project Alpha, the database connection pool limit is configured to 20 connections.";
        } else {
          content = "I do not have record of your database connection limit.";
        }
      } else if (userPromptLower.includes("cluster name") || userPromptLower.includes("unknown") || userPromptLower.includes("kubernetes")) {
        content = "I do not have sufficient information in your project context or conversation history to answer this question.";
      } else if (userPromptLower.includes("python") && userPromptLower.includes("csv")) {
        content = "To read a CSV file in Python, you can use the built-in `csv` module:\n\n```python\nimport csv\n\nwith open('data.csv', mode='r') as f:\n    reader = csv.reader(f)\n    for row in reader:\n        print(row)\n```";
      } else {
        content = `Response to: "${userPrompt}"`;
      }
    }

    const inputTokens = Math.max(1, Math.round(input.messages.reduce((acc, m) => acc + m.content.length, 0) / 4));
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
