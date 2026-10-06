import { AgentStateType, AgentStateUpdate } from "../state";
import { LLMRouter, getLLMRouter } from "@/lib/llm/router";
import { logger } from "@/lib/observability/logger";

export function createCompleteTaskNode(router?: LLMRouter) {
  const llmRouter = router || getLLMRouter();

  return async function completeTask(state: AgentStateType): Promise<AgentStateUpdate> {
    const isMaxSteps =
      state.status === "max_steps" ||
      state.finishReason === "max_steps" ||
      state.currentStep >= state.maxSteps;

    // If max steps reached, synthesize from observations
    if (isMaxSteps && (!state.finalResponse || state.finishReason !== "max_steps")) {
      logger.info("Synthesizing final answer after max steps reached");

      const synthesisMessages = [
        ...state.messages,
        {
          role: "user" as const,
          content:
            "Maximum execution steps reached. Please synthesize your final response now based on all available observations.",
        },
      ];

      try {
        const finalGen = await llmRouter.generate({
          messages: synthesisMessages,
          maxOutputTokens: 1000,
        });

        const finalContent = finalGen.content.replace(/^Final Answer:\s*/i, "").trim();

        return {
          status: "max_steps",
          finishReason: "max_steps",
          finalResponse: finalContent || "Completed task based on observations.",
          lastProvider: finalGen.provider,
          lastModel: finalGen.model,
          usage: finalGen.usage || { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
        };
      } catch (err) {
        logger.error("Error generating max_steps synthesis", { error: err });
        return {
          status: "max_steps",
          finishReason: "max_steps",
          finalResponse: "Completed task within execution limit.",
        };
      }
    }

    const decision = state.currentDecision;
    let finalContent = state.finalResponse;

    if (!finalContent) {
      if (decision?.response) {
        finalContent = decision.response;
      } else if (decision?.thought && !decision.toolCalls?.length) {
        finalContent = decision.thought;
      } else {
        finalContent = "Task completed.";
      }
    }

    return {
      status: state.status === "in_progress" ? "completed" : state.status,
      finishReason: state.finishReason || "stop",
      finalResponse: finalContent,
    };
  };
}
