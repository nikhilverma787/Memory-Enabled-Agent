import crypto from "crypto";
import { AgentConfig, AgentExecutionResult, AgentExecutionState, AgentStep } from "./types";
import { ToolRegistry, getToolRegistry } from "./tools/registry";
import { ToolExecutor, getToolExecutor } from "./tools/executor";
import { getLLMRouter, LLMRouter } from "@/lib/llm/router";
import { ProviderError } from "@/lib/llm/errors";
import { ChatMessage, TokenUsage } from "@/lib/llm/types";
import { logger } from "@/lib/observability/logger";
import { TraceCollector } from "@/lib/observability/tracer";
import { buildAgentGraph } from "./graph/builder";
import { PostgresCheckpointSaver } from "./graph/checkpoint";
import { BaseCheckpointSaver } from "@langchain/langgraph";

export type AgentStreamEvent =
  | { type: "status"; stage: string; detail?: string }
  | { type: "tool"; step: number; tools: string[] }
  | { type: "delta"; content: string };

export interface RunAgentInput {
  userId: string;
  sessionId: string;
  clientTurnId?: string;
  resumeThreadId?: string;
  message: string;
  contextMessages: ChatMessage[];
  config?: AgentConfig;
  signal?: AbortSignal;
  onEvent?: (event: AgentStreamEvent) => void;
}

export class AgentRuntime {
  private registry: ToolRegistry;
  private executor: ToolExecutor;
  private router: LLMRouter;
  private checkpointer?: BaseCheckpointSaver;
  private compiledGraph: ReturnType<typeof buildAgentGraph> | null = null;

  constructor(
    registry?: ToolRegistry,
    executor?: ToolExecutor,
    router?: LLMRouter,
    checkpointer?: BaseCheckpointSaver
  ) {
    this.registry = registry || getToolRegistry();
    this.executor = executor || getToolExecutor();
    this.router = router || getLLMRouter();
    this.checkpointer = checkpointer;
  }

  /**
   * Caches the compiled LangGraph state graph safely by configuration,
   * avoiding recompiling the graph on every incoming request.
   */
  public getCompiledGraph(
    customCheckpointer?: BaseCheckpointSaver
  ): ReturnType<typeof buildAgentGraph> {
    if (customCheckpointer) {
      return buildAgentGraph({
        registry: this.registry,
        executor: this.executor,
        router: this.router,
        checkpointer: customCheckpointer,
      });
    }

    if (!this.compiledGraph) {
      this.compiledGraph = buildAgentGraph({
        registry: this.registry,
        executor: this.executor,
        router: this.router,
        checkpointer: this.checkpointer,
      });
    }

    return this.compiledGraph;
  }

  async run(input: RunAgentInput): Promise<AgentExecutionResult> {
    const start = Date.now();
    const { userId, sessionId, clientTurnId, message, contextMessages, config } = input;

    const maxSteps = config?.maxSteps ?? 5;
    const maxToolExecutions = config?.maxToolExecutions ?? 10;
    const timeoutMs = config?.timeoutMs ?? parseInt(process.env.AGENT_TIMEOUT_MS || "60000", 10);
    const enableLoopDetection = config?.enableLoopDetection ?? true;

    logger.debug("Executing Agent turn via LangGraph engine", {
      userId,
      sessionId,
      clientTurnId,
      maxSteps,
    });

    const graph = this.getCompiledGraph(this.checkpointer);

    // Use a fresh attempt UUID per execution so retries never load corrupted partial checkpoint state,
    // unless a caller explicitly passes a tenant-verified resumeThreadId to recover a checkpointed run.
    const executionId =
      clientTurnId || `exec-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    let thread_id = `${userId}:${sessionId}:${executionId}:${crypto.randomUUID()}`;
    if (input.resumeThreadId) {
      const expectedPrefix = `${userId}:${sessionId}:`;
      if (!input.resumeThreadId.startsWith(expectedPrefix)) {
        throw new Error("Cross-tenant or cross-session checkpoint resume rejected.");
      }
      thread_id = input.resumeThreadId;
    }
    const deadlineMs = start + timeoutMs;
    const graphConfig = {
      configurable: {
        thread_id,
        userId,
        sessionId,
        signal: input.signal,
        deadlineMs,
      },
      ...(input.signal ? { signal: input.signal } : {}),
    };

    const emitEvent = (ev: AgentStreamEvent) => {
      if (input.signal?.aborted || !input.onEvent) return;
      try {
        input.onEvent(ev);
      } catch {
        // Ignore downstream transport/stream closure errors so agent state isn't corrupted
      }
    };

    const contextTainted = Boolean(
      (contextMessages as { tainted?: boolean; diagnostics?: { taintedByUntrustedData?: boolean } })
        ?.tainted ||
      (contextMessages as { diagnostics?: { taintedByUntrustedData?: boolean } })?.diagnostics
        ?.taintedByUntrustedData
    );

    const initialState = {
      userId,
      sessionId,
      clientTurnId,
      objective: message,
      messages: [...contextMessages],
      taintedByUntrustedData: contextTainted,
      maxSteps,
      maxToolExecutions,
      timeoutMs,
      enableLoopDetection,
      startTime: start,
    };

    const tracer = new TraceCollector();
    let finalState: Record<string, unknown> = {};
    try {
      if (input.onEvent) {
        emitEvent({ type: "status", stage: "understanding", detail: "Analyzing request..." });
        const stream = await graph.stream(initialState, {
          ...graphConfig,
          streamMode: ["updates", "custom"],
        });

        const mergedSteps: AgentStep[] = [];
        const mergedToolsUsed = new Set<string>();
        const mergedObservations: Array<{ toolName: string; result: unknown; isError?: boolean }> =
          [];
        const mergedCompletedActions: string[] = [];
        const mergedUsage: TokenUsage = { inputTokens: 0, outputTokens: 0, totalTokens: 0 };
        let lastChunkTime = Date.now();
        let streamedContent = "";

        for await (const rawChunk of stream) {
          const [mode, chunk] = Array.isArray(rawChunk)
            ? (rawChunk as [string, unknown])
            : ["updates", rawChunk];

          if (mode === "custom") {
            const custom = chunk as { type?: string; content?: string } | null;
            if (
              custom?.type === "delta" &&
              typeof custom.content === "string" &&
              custom.content.length > 0
            ) {
              streamedContent += custom.content;
              emitEvent({ type: "delta", content: custom.content });
            }
            continue;
          }

          for (const [nodeName, update] of Object.entries(
            chunk as Record<string, Record<string, unknown>>
          )) {
            if (!update || typeof update !== "object") continue;

            const chunkNow = Date.now();
            tracer.recordSpan(`langgraph.node.${nodeName}`, lastChunkTime, chunkNow, "ok", {
              step:
                typeof update.currentStep === "number" ? update.currentStep : mergedSteps.length,
              ...(typeof update.lastProvider === "string" ? { provider: update.lastProvider } : {}),
              ...(typeof update.lastModel === "string" ? { model: update.lastModel } : {}),
            });
            lastChunkTime = chunkNow;

            if (Array.isArray(update.steps)) {
              mergedSteps.push(...(update.steps as AgentStep[]));
            }
            if (Array.isArray(update.toolsUsed)) {
              for (const t of update.toolsUsed as string[]) mergedToolsUsed.add(t);
            }
            if (Array.isArray(update.observations)) {
              mergedObservations.push(
                ...(update.observations as Array<{
                  toolName: string;
                  result: unknown;
                  isError?: boolean;
                }>)
              );
            }
            if (Array.isArray(update.completedActions)) {
              mergedCompletedActions.push(...(update.completedActions as string[]));
            }
            if (update.usage && typeof update.usage === "object") {
              const u = update.usage as TokenUsage;
              mergedUsage.inputTokens = (mergedUsage.inputTokens || 0) + (u.inputTokens || 0);
              mergedUsage.outputTokens = (mergedUsage.outputTokens || 0) + (u.outputTokens || 0);
              mergedUsage.totalTokens = (mergedUsage.totalTokens || 0) + (u.totalTokens || 0);
            }

            finalState = { ...finalState, ...update };

            if (nodeName === "understand_objective") {
              emitEvent({ type: "status", stage: "thinking", detail: "Planning next step..." });
            } else if (nodeName === "agent_decision") {
              const decision = update.currentDecision as
                { type?: string; toolCalls?: Array<{ name: string }> } | undefined;
              if (decision?.type === "tool_call" && decision.toolCalls?.length) {
                const names = decision.toolCalls.map((tc) => tc.name);
                emitEvent({
                  type: "status",
                  stage: "tool_execution",
                  detail: `Running ${names.join(", ")}...`,
                });
              }
            } else if (nodeName === "invoke_tools") {
              const stepNum = mergedSteps.length;
              const tools = (update.toolsUsed as string[]) || [];
              emitEvent({ type: "tool", step: stepNum, tools });
              emitEvent({
                type: "status",
                stage: "synthesizing",
                detail: "Reviewing observations...",
              });
            } else if (nodeName === "complete_task" || nodeName === "clarification") {
              const text = typeof update.finalResponse === "string" ? update.finalResponse : "";
              // Only emit final text if provider did not already stream deltas live (e.g. JSON structured answer or clarification fallback)
              if (text && streamedContent.length === 0) {
                emitEvent({ type: "delta", content: text });
              }
            }
          }
        }

        finalState.steps = mergedSteps;
        finalState.toolsUsed = Array.from(mergedToolsUsed);
        finalState.observations = mergedObservations;
        finalState.completedActions = mergedCompletedActions;
        finalState.usage = mergedUsage;
      } else {
        finalState = (await tracer.traceAsync(
          "langgraph.invoke",
          () => graph.invoke(initialState, graphConfig) as Promise<Record<string, unknown>>,
          { sessionId }
        )) as Record<string, unknown>;
      }
    } catch (err: unknown) {
      if (input.signal?.aborted) {
        logger.info("LangGraph execution cancelled by client abort signal", { sessionId });
        throw err instanceof ProviderError
          ? err
          : new ProviderError("Request aborted by client", "TIMEOUT", "agent-runtime", false, 499);
      }
      if (err instanceof ProviderError) {
        throw err;
      }
      logger.error("LangGraph execution error", {
        error: err instanceof Error ? err.message : String(err),
      });
      const latencyMs = Date.now() - start;
      const emptyUsage: TokenUsage = { inputTokens: 0, outputTokens: 0, totalTokens: 0 };
      const fallbackState: AgentExecutionState = {
        objective: message,
        constraints: [],
        steps: [],
        toolsUsed: [],
        completedActions: [],
        observations: [],
        status: "error",
      };
      return {
        content: "An error occurred while processing your request.",
        steps: [],
        toolsUsed: [],
        finishReason: "error",
        usage: emptyUsage,
        latencyMs,
        state: fallbackState,
      };
    }

    const latencyMs = Date.now() - start;

    const executionState: AgentExecutionState = {
      objective: message,
      constraints: [],
      steps: (finalState.steps as AgentStep[]) || [],
      toolsUsed: (finalState.toolsUsed as string[]) || [],
      completedActions: (finalState.completedActions as string[]) || [],
      observations:
        (finalState.observations as Array<{
          toolName: string;
          result: unknown;
          isError?: boolean;
        }>) || [],
      status: (finalState.status as AgentExecutionState["status"]) || "completed",
    };

    const resolvedUsage = (finalState.usage as TokenUsage) || {
      inputTokens: 0,
      outputTokens: 0,
      totalTokens: 0,
    };
    const resolvedProvider = (finalState.lastProvider as string | null) || undefined;
    const resolvedModel = (finalState.lastModel as string | null) || undefined;
    const trace = tracer.finalize(resolvedModel, resolvedUsage);

    return {
      content: (finalState.finalResponse as string | null) || "Completed turn.",
      steps: executionState.steps,
      toolsUsed: executionState.toolsUsed,
      finishReason:
        (finalState.finishReason as AgentExecutionResult["finishReason"]) ||
        (finalState.status === "needs_clarification"
          ? "clarification"
          : finalState.status === "timeout"
            ? "timeout"
            : finalState.status === "max_steps"
              ? "max_steps"
              : "stop"),
      usage: resolvedUsage,
      latencyMs,
      provider: resolvedProvider,
      model: resolvedModel,
      trace,
      state: executionState,
    };
  }
}

let defaultAgentRuntime: AgentRuntime | null = null;

export function getAgentRuntime(): AgentRuntime {
  if (!defaultAgentRuntime) {
    defaultAgentRuntime = new AgentRuntime(
      undefined,
      undefined,
      undefined,
      new PostgresCheckpointSaver()
    );
  }
  return defaultAgentRuntime;
}
