export type ChatRole = "system" | "user" | "assistant" | "tool";

export interface ChatToolCall {
  id: string;
  type: "function";
  function: {
    name: string;
    arguments: string;
  };
  extra_content?: Record<string, unknown>;
}

export interface ChatMessage {
  role: ChatRole;
  content: string;
  tool_calls?: ChatToolCall[];
  tool_call_id?: string;
  name?: string;
}

export interface GenerateInput {
  messages: ChatMessage[];
  model?: string;
  maxOutputTokens?: number;
  temperature?: number;
  signal?: AbortSignal;
  deadlineMs?: number;
  responseFormat?: { type: "json_object" | "text" };
  onToken?: (delta: string) => void;
  tools?: Array<{
    type: "function";
    function: {
      name: string;
      description?: string;
      parameters?: Record<string, unknown>;
    };
  }>;
}

export interface TokenUsage {
  inputTokens?: number;
  outputTokens?: number;
  totalTokens?: number;
}

export interface GenerateResult {
  content: string;
  provider: string;
  model: string;
  requestId?: string;
  usage: TokenUsage;
  finishReason?: string;
  latencyMs: number;
  toolCalls?: ChatToolCall[];
}

export interface LLMProvider {
  readonly id: string;
  generate(input: GenerateInput): Promise<GenerateResult>;
}
