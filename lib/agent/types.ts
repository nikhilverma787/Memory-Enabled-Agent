import { TokenUsage } from "@/lib/llm/types";
import type { AgentTraceSummary } from "@/lib/observability/tracer";
import { z } from "zod";

export interface ToolExecutionContext {
  userId: string;
  sessionId?: string;
  clientTurnId?: string;
  messageId?: string;
  approvedActionId?: string;
  tainted?: boolean;
  signal?: AbortSignal;
}

export interface PreparedApprovalResult {
  args?: Record<string, unknown>;
  preview?: { to?: string; subject?: string; body?: string };
  rejectError?: string;
}

export interface ToolDefinition<TArgs = Record<string, unknown>, TResult = unknown> {
  name: string;
  description: string;
  inputSchema: {
    type: "object";
    properties: Record<string, unknown>;
    required?: string[];
  };
  validationSchema?: z.ZodType<TArgs>;
  requiresAuth?: boolean;
  requiresApproval?: boolean;
  isApprovalRequired?: (context: ToolExecutionContext, args: TArgs) => boolean;
  prepareApproval?: (
    context: ToolExecutionContext,
    args: TArgs
  ) => Promise<PreparedApprovalResult>;
  approvalActionType?: string;
  isReadOnly?: boolean;
  readsUntrustedContent?: boolean;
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

export interface AgentToolCall {
  id?: string;
  name: string;
  arguments: Record<string, unknown>;
  result?: ToolExecutionResult;
}

export interface AgentStep {
  step: number;
  thought?: string;
  toolCall?: {
    name: string;
    arguments: Record<string, unknown>;
  };
  toolResult?: ToolExecutionResult;
  toolCalls?: AgentToolCall[];
}

export type AgentDecisionType = "response" | "tool_call" | "clarification";

export interface AgentDecision {
  type: AgentDecisionType;
  thought?: string;
  response?: string;
  usedNativeToolCalls?: boolean;
  toolCalls?: Array<{
    id?: string;
    name: string;
    arguments: Record<string, unknown>;
    rawArguments?: string;
    extra_content?: Record<string, unknown>;
  }>;
  clarificationQuestion?: string;
}

export interface AgentExecutionState {
  objective: string;
  constraints: string[];
  steps: AgentStep[];
  toolsUsed: string[];
  completedActions: string[];
  observations: Array<{ toolName: string; result: unknown; isError?: boolean }>;
  status:
    | "in_progress"
    | "completed"
    | "needs_clarification"
    | "needs_approval"
    | "max_steps"
    | "timeout"
    | "error";
  remainingWork?: string;
}

export interface AgentConfig {
  maxSteps?: number;
  maxToolExecutions?: number;
  timeoutMs?: number;
  maxTokens?: number;
  enableLoopDetection?: boolean;
  maxConsecutiveIdenticalCalls?: number;
}

export interface AgentExecutionResult {
  content: string;
  steps: AgentStep[];
  toolsUsed: string[];
  finishReason: "stop" | "max_steps" | "timeout" | "error" | "clarification";
  usage: TokenUsage;
  latencyMs: number;
  provider?: string;
  model?: string;
  trace?: AgentTraceSummary;
  state?: AgentExecutionState;
}
