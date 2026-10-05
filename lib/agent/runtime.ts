import {
  AgentConfig,
  AgentExecutionResult,
  AgentStep,
} from "./types";
import { ToolRegistry, getToolRegistry } from "./tools/registry";
import { ToolExecutor, getToolExecutor } from "./tools/executor";
import { getLLMRouter, LLMRouter } from "@/lib/llm/router";
import { ChatMessage, TokenUsage } from "@/lib/llm/types";
import { logger } from "@/lib/observability/logger";
import { AgentStateTracker } from "./state";
import { buildAgentGraph } from "./graph/builder";
import { PostgresCheckpointSaver } from "./graph/checkpoint";
import { BaseCheckpointSaver } from "@langchain/langgraph";

export interface RunAgentInput {
  userId: string;
  sessionId: string;
  clientTurnId?: string;
  message: string;
  contextMessages: ChatMessage[];
  config?: AgentConfig;
  signal?: AbortSignal;
}

export class AgentRuntime {
  private registry: ToolRegistry;
  private executor: ToolExecutor;
  private router: LLMRouter;
  private checkpointer?: BaseCheckpointSaver;
  private defaultCheckpointer = new PostgresCheckpointSaver();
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
  public getCompiledGraph(customCheckpointer?: BaseCheckpointSaver): ReturnType<typeof buildAgentGraph> {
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
        checkpointer: this.checkpointer || this.defaultCheckpointer,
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

    logger.debug("Executing Agent turn via LangGraph engine", {
      userId,
      sessionId,
      clientTurnId,
      maxSteps,
    });

    // Reuse compiled graph by configuration with isolated execution state
    const graph = this.getCompiledGraph(this.checkpointer);

    const executionId = clientTurnId || `exec-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const thread_id = `${userId}:${sessionId}:${executionId}`;
    const graphConfig = {
      configurable: {
        thread_id,
        userId,
        sessionId,
      },
    };

    const initialState = {
      userId,
      sessionId,
      clientTurnId,
      objective: message,
      messages: [...contextMessages],
      maxSteps,
      maxToolExecutions,
      timeoutMs,
      startTime: start,
    };

    let finalState;
    try {
      finalState = await graph.invoke(initialState, graphConfig);
    } catch (err: unknown) {
      logger.error("LangGraph execution error", { error: err });
      const latencyMs = Date.now() - start;
      const emptyUsage: TokenUsage = { inputTokens: 0, outputTokens: 0, totalTokens: 0 };
      const fallbackTracker = new AgentStateTracker(message);
      fallbackTracker.status = "error";
      return {
        content: "An error occurred while processing your request.",
        steps: [],
        toolsUsed: [],
        finishReason: "error",
        usage: emptyUsage,
        latencyMs,
        state: fallbackTracker,
      };
    }

    const latencyMs = Date.now() - start;

    // Build compatible state tracker for consumers
    const stateTracker = new AgentStateTracker(message);
    stateTracker.steps = (finalState.steps as AgentStep[]) || [];
    stateTracker.toolsUsed = (finalState.toolsUsed as string[]) || [];
    stateTracker.observations = (finalState.observations as Array<{ toolName: string; result: unknown; isError?: boolean }>) || [];
    stateTracker.completedActions = (finalState.completedActions as string[]) || [];
    stateTracker.status = finalState.status || "completed";

    return {
      content: finalState.finalResponse || "Completed turn.",
      steps: (finalState.steps as AgentStep[]) || [],
      toolsUsed: (finalState.toolsUsed as string[]) || [],
      finishReason:
        finalState.finishReason ||
        (finalState.status === "needs_clarification"
          ? "clarification"
          : finalState.status === "timeout"
          ? "timeout"
          : finalState.status === "max_steps"
          ? "max_steps"
          : "stop"),
      usage: finalState.usage || { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
      latencyMs,
      state: stateTracker,
    };
  }
}

let defaultAgentRuntime: AgentRuntime | null = null;

export function getAgentRuntime(): AgentRuntime {
  if (!defaultAgentRuntime) {
    defaultAgentRuntime = new AgentRuntime();
  }
  return defaultAgentRuntime;
}
