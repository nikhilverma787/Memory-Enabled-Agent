import { Annotation } from "@langchain/langgraph";
import { ChatMessage, TokenUsage } from "@/lib/llm/types";
import { AgentDecision, AgentStep } from "../types";

export interface StateObservation {
  toolName: string;
  result: unknown;
  isError?: boolean;
}

export const AgentStateAnnotation = Annotation.Root({
  // Identity & Scoping
  userId: Annotation<string>({
    reducer: (x, y) => y ?? x,
    default: () => "",
  }),
  sessionId: Annotation<string>({
    reducer: (x, y) => y ?? x,
    default: () => "",
  }),
  clientTurnId: Annotation<string | undefined>({
    reducer: (x, y) => y ?? x,
    default: () => undefined,
  }),
  objective: Annotation<string>({
    reducer: (x, y) => y ?? x,
    default: () => "",
  }),
  constraints: Annotation<string[]>({
    reducer: (x, y) => (y ? [...x, ...y] : x),
    default: () => [],
  }),

  // Conversation & Scratchpad Messages
  messages: Annotation<ChatMessage[], ChatMessage[] | { replace: ChatMessage[] }>({
    reducer: (prev, next) =>
      !next ? prev : Array.isArray(next) ? prev.concat(next) : next.replace,
    default: () => [],
  }),

  // Tool & Execution Tracking
  toolsUsed: Annotation<string[]>({
    reducer: (prev, next) => {
      const set = new Set([...prev, ...(next || [])]);
      return Array.from(set);
    },
    default: () => [],
  }),
  toolExecutionCount: Annotation<number>({
    reducer: (prev, next) => prev + (typeof next === "number" ? next : 0),
    default: () => 0,
  }),
  enableLoopDetection: Annotation<boolean>({
    reducer: (x, y) => (typeof y === "boolean" ? y : x),
    default: () => true,
  }),
  taintedByUntrustedData: Annotation<boolean>({
    reducer: (prev, next) => Boolean(prev || next),
    default: () => false,
  }),
  steps: Annotation<AgentStep[]>({
    reducer: (prev, next) => (next ? prev.concat(next) : prev),
    default: () => [],
  }),
  observations: Annotation<StateObservation[]>({
    reducer: (prev, next) => (next ? prev.concat(next) : prev),
    default: () => [],
  }),
  completedActions: Annotation<string[]>({
    reducer: (prev, next) => (next ? prev.concat(next) : prev),
    default: () => [],
  }),

  // Decision & Control Flow
  currentDecision: Annotation<AgentDecision | null>({
    reducer: (x, y) => y ?? x,
    default: () => null,
  }),
  status: Annotation<
    | "in_progress"
    | "completed"
    | "needs_clarification"
    | "needs_approval"
    | "max_steps"
    | "timeout"
    | "error"
  >({
    reducer: (x, y) => y ?? x,
    default: () => "in_progress",
  }),
  finishReason: Annotation<"stop" | "max_steps" | "timeout" | "error" | "clarification">({
    reducer: (x, y) => y ?? x,
    default: () => "stop",
  }),
  finalResponse: Annotation<string | null>({
    reducer: (x, y) => y ?? x,
    default: () => null,
  }),
  clarificationQuestion: Annotation<string | null>({
    reducer: (x, y) => y ?? x,
    default: () => null,
  }),
  userApproval: Annotation<boolean | null>({
    reducer: (x, y) => y ?? x,
    default: () => null,
  }),

  // Resource & Limit Tracking
  currentStep: Annotation<number>({
    reducer: (x, y) => (typeof y === "number" ? y : x),
    default: () => 0,
  }),
  maxSteps: Annotation<number>({
    reducer: (x, y) => y ?? x,
    default: () => 5,
  }),
  maxToolExecutions: Annotation<number>({
    reducer: (x, y) => y ?? x,
    default: () => 10,
  }),
  timeoutMs: Annotation<number>({
    reducer: (x, y) => y ?? x,
    default: () => 30000,
  }),
  startTime: Annotation<number>({
    reducer: (x, y) => y ?? x,
    default: () => Date.now(),
  }),
  usage: Annotation<TokenUsage>({
    reducer: (prev, next) => ({
      inputTokens: (prev.inputTokens || 0) + (next?.inputTokens || 0),
      outputTokens: (prev.outputTokens || 0) + (next?.outputTokens || 0),
      totalTokens: (prev.totalTokens || 0) + (next?.totalTokens || 0),
    }),
    default: () => ({ inputTokens: 0, outputTokens: 0, totalTokens: 0 }),
  }),
  lastProvider: Annotation<string | null>({
    reducer: (x, y) => y ?? x,
    default: () => null,
  }),
  lastModel: Annotation<string | null>({
    reducer: (x, y) => y ?? x,
    default: () => null,
  }),
  error: Annotation<string | null>({
    reducer: (x, y) => y ?? x,
    default: () => null,
  }),
});

export type AgentStateType = typeof AgentStateAnnotation.State;
export type AgentStateUpdate = typeof AgentStateAnnotation.Update;
