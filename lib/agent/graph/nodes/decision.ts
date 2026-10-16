import { AgentStateType, AgentStateUpdate } from "../state";
import { ToolRegistry, getToolRegistry } from "@/lib/agent/tools/registry";
import { LLMRouter, getLLMRouter } from "@/lib/llm/router";
import { parseAgentDecision, createAnswerStreamFilter } from "@/lib/agent/decision";
import { logger } from "@/lib/observability/logger";
import {
  compactMessagesForModelBudget,
  estimateToolsTokens,
  getTokenBudgetConfigForModel,
} from "@/lib/chat/token-budget";

export function createDecisionNode(registry?: ToolRegistry, router?: LLMRouter) {
  const toolRegistry = registry || getToolRegistry();
  const llmRouter = router || getLLMRouter();

  return async function agentDecision(
    state: AgentStateType,
    config?: {
      configurable?: { signal?: AbortSignal; deadlineMs?: number };
      writer?: (chunk: unknown) => void;
    }
  ): Promise<AgentStateUpdate> {
    const now = Date.now();
    const startTime = state.startTime || now;
    const elapsed = now - startTime;
    const deadlineMs = config?.configurable?.deadlineMs ?? startTime + state.timeoutMs;
    const signal = config?.configurable?.signal;

    if (signal?.aborted) {
      return {
        status: "timeout",
        finishReason: "timeout",
        finalResponse: state.finalResponse || "Request cancelled.",
      };
    }

    // Timeout check
    if (elapsed > state.timeoutMs) {
      logger.warn("Agent execution timed out", { elapsed, timeoutMs: state.timeoutMs });
      return {
        status: "timeout",
        finishReason: "timeout",
        finalResponse: state.finalResponse || "Execution timed out while processing your request.",
      };
    }

    // Step limit check
    if (state.currentStep >= state.maxSteps) {
      logger.warn("Agent reached max steps", {
        currentStep: state.currentStep,
        maxSteps: state.maxSteps,
      });
      return {
        status: "max_steps",
        finishReason: "max_steps",
      };
    }

    // Map LLM-facing tools for provider (internal-only diagnostic tools are excluded)
    const availableTools = toolRegistry.listTools({ includeInternal: false });
    const providerTools = availableTools.map((t) => ({
      type: "function" as const,
      function: {
        name: t.name,
        description: t.description,
        parameters: {
          type: "object",
          properties: t.inputSchema.properties || {},
          required: t.inputSchema.required || [],
        },
      },
    }));

    // Re-check model context budget on every step and compact old observations if needed
    const toolsTokens = estimateToolsTokens(providerTools);
    const budgetConfig = getTokenBudgetConfigForModel();
    const boundedMessages = compactMessagesForModelBudget(
      state.messages,
      toolsTokens,
      budgetConfig
    );

    logger.debug("Agent invoking LLM decision in LangGraph", {
      currentStep: state.currentStep,
      messageCount: boundedMessages.length,
    });

    const streamFilter = config?.writer
      ? createAnswerStreamFilter((delta) => {
          config.writer?.({ type: "delta", content: delta });
        })
      : null;

    const response = await llmRouter.generate({
      messages: boundedMessages,
      maxOutputTokens: 800,
      temperature: 0.1,
      tools: providerTools,
      signal,
      deadlineMs,
      onToken: streamFilter ? (delta) => streamFilter.push(delta) : undefined,
    });

    const decision = parseAgentDecision(response);

    return {
      currentDecision: decision,
      currentStep: state.currentStep + 1,
      lastProvider: response.provider,
      lastModel: response.model,
      usage: response.usage || { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
    };
  };
}
