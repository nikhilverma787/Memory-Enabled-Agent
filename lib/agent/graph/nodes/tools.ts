import { AgentStateType, AgentStateUpdate, StateObservation } from "../state";
import { ToolExecutor, getToolExecutor } from "@/lib/agent/tools/executor";
import { AgentStep, AgentToolCall, ToolExecutionContext } from "@/lib/agent/types";
import { ChatMessage } from "@/lib/llm/types";
import { logger } from "@/lib/observability/logger";

export function createToolInvocationNode(executor?: ToolExecutor) {
  const toolExecutor = executor || getToolExecutor();

  return async function invokeTools(
    state: AgentStateType
  ): Promise<AgentStateUpdate> {
    const decision = state.currentDecision;
    if (!decision || !decision.toolCalls || decision.toolCalls.length === 0) {
      return {};
    }

    const context: ToolExecutionContext = {
      userId: state.userId,
      sessionId: state.sessionId,
      clientTurnId: state.clientTurnId,
    };

    const newMessages: ChatMessage[] = [];
    const newSteps: AgentStep[] = [];
    const newObservations: StateObservation[] = [];
    const newlyUsedTools: string[] = [];
    const newlyCompletedActions: string[] = [];

    const now = Date.now();
    const remainingTime = Math.max(1000, state.timeoutMs - (now - state.startTime));

    // Check for loop detection
    const firstCall = decision.toolCalls[0];
    const stringifiedFirstArgs = JSON.stringify(firstCall.arguments || {});
    const lastStep = state.steps.length > 0 ? state.steps[state.steps.length - 1] : null;

    if (
      lastStep &&
      lastStep.toolCall &&
      lastStep.toolCall.name === firstCall.name &&
      JSON.stringify(lastStep.toolCall.arguments || {}) === stringifiedFirstArgs
    ) {
      logger.warn("Agent loop detected in LangGraph tool node", {
        toolName: firstCall.name,
      });

      newMessages.push({
        role: "assistant",
        content: `Action: ${firstCall.name}\nAction Input: ${stringifiedFirstArgs}`,
      });
      newMessages.push({
        role: "user",
        content: `Observation: [System Guardrail] You have already executed tool "${firstCall.name}" with these exact parameters. Do not repeat the same tool call. Formulate your Final Answer or try an alternative approach.`,
      });

      return {
        messages: newMessages,
      };
    }

    const stepToolCalls: AgentToolCall[] = [];

    for (const call of decision.toolCalls) {
      if (state.toolsUsed.length + newlyUsedTools.length >= state.maxToolExecutions) {
        logger.warn("Max tool executions reached in LangGraph", {
          maxToolExecutions: state.maxToolExecutions,
        });
        break;
      }

      const toolName = call.name;
      const toolArgs = call.arguments || {};

      newlyUsedTools.push(toolName);
      newlyCompletedActions.push(toolName);

      const toolResult = await toolExecutor.executeTool(
        toolName,
        toolArgs,
        context,
        Math.min(10000, remainingTime)
      );

      const agentToolCall: AgentToolCall = {
        id: call.id,
        name: toolName,
        arguments: toolArgs,
        result: toolResult,
      };
      stepToolCalls.push(agentToolCall);

      newObservations.push({
        toolName,
        result: toolResult.result || toolResult.error,
        isError: toolResult.status !== "success",
      });

      const observationText =
        toolResult.status === "success"
          ? typeof toolResult.result === "string"
            ? toolResult.result
            : JSON.stringify(toolResult.result)
          : `Error (${toolResult.status}): ${toolResult.error || "Tool execution failed"}`;

      newMessages.push({
        role: "assistant",
        content: `Action: ${toolName}\nAction Input: ${JSON.stringify(toolArgs)}`,
      });

      newMessages.push({
        role: "user",
        content: `Observation: ${observationText}`,
      });
    }

    const currentStepRecord: AgentStep = {
      step: state.currentStep,
      thought: decision.thought || "Executing requested tool action...",
      toolCall: stepToolCalls[0]
        ? { name: stepToolCalls[0].name, arguments: stepToolCalls[0].arguments }
        : undefined,
      toolResult: stepToolCalls[0]?.result,
      toolCalls: stepToolCalls,
    };
    newSteps.push(currentStepRecord);

    return {
      messages: newMessages,
      steps: newSteps,
      observations: newObservations,
      toolsUsed: newlyUsedTools,
      completedActions: newlyCompletedActions,
    };
  };
}
