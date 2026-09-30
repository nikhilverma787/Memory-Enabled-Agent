import { TokenUsage } from "@/lib/llm/types";

export interface ToolExecutionContext {
  userId: string;
  sessionId?: string;
  clientTurnId?: string;
  messageId?: string;
  signal?: AbortSignal;
}

export interface ToolDefinition<TArgs = Record<string, unknown>, TResult = unknown> {
  name: string;
  description: string;
  inputSchema: {
    type: "object";
    properties: Record<string, unknown>;
    required?: string[];
  };
  requiresAuth?: boolean;
  handler: (context: ToolExecutionContext, args: TArgs) => Promise<TResult>;
}

export interface ToolExecutionResult {
  toolName: string;
  status: "success" | "failed" | "rejected" | "timed_out";
  args: Record<string, unknown>;
  result?: unknown;
  error?: string;
  durationMs: number;
}

export interface AgentStep {
  step: number;
  thought: string;
  toolCall?: {
    name: string;
    arguments: Record<string, unknown>;
  };
  toolResult?: ToolExecutionResult;
}

export interface AgentConfig {
  maxSteps?: number;
  timeoutMs?: number;
  maxTokens?: number;
  enableLoopDetection?: boolean;
}

export interface AgentExecutionResult {
  content: string;
  steps: AgentStep[];
  toolsUsed: string[];
  finishReason: "stop" | "max_steps" | "timeout" | "error";
  usage: TokenUsage;
  latencyMs: number;
}
