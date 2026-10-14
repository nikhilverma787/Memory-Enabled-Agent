import { AgentStateType, AgentStateUpdate, StateObservation } from "../state";
import { ToolExecutor, getToolExecutor } from "@/lib/agent/tools/executor";
import { getToolRegistry } from "@/lib/agent/tools/registry";
import { AgentStep, AgentToolCall, ToolExecutionContext } from "@/lib/agent/types";
import { ChatMessage, ChatToolCall } from "@/lib/llm/types";
import { logger } from "@/lib/observability/logger";

function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map(canonicalJson).join(",")}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`).join(",")}}`;
}

function buildCallSignature(name: string, args: Record<string, unknown>): string {
  return `${name}:${canonicalJson(args || {})}`;
}

export function createToolInvocationNode(executor?: ToolExecutor) {
  const toolExecutor = executor || getToolExecutor();

  return async function invokeTools(state: AgentStateType): Promise<AgentStateUpdate> {
    const decision = state.currentDecision;
    if (!decision || !decision.toolCalls || decision.toolCalls.length === 0) {
      return {};
    }

    let tainted = Boolean(state.taintedByUntrustedData);
    const context: ToolExecutionContext = {
      userId: state.userId,
      sessionId: state.sessionId,
      clientTurnId: state.clientTurnId,
      tainted,
    };

    const newMessages: ChatMessage[] = [];
    const newSteps: AgentStep[] = [];
    const newObservations: StateObservation[] = [];
    const newlyUsedTools: string[] = [];
    const newlyCompletedActions: string[] = [];
    let stepExecutionCount = 0;

    const now = Date.now();
    const remainingTime = Math.max(1000, state.timeoutMs - (now - state.startTime));

    // Build set of all previously executed (name, args) pairs across the entire run
    const seenCallSignatures = new Set<string>();
    for (const step of state.steps) {
      if (step.toolCalls && step.toolCalls.length > 0) {
        for (const tc of step.toolCalls) {
          seenCallSignatures.add(buildCallSignature(tc.name, tc.arguments || {}));
        }
      } else if (step.toolCall) {
        seenCallSignatures.add(
          buildCallSignature(step.toolCall.name, step.toolCall.arguments || {})
        );
      }
    }

    const useNativeFormat = Boolean(decision.usedNativeToolCalls);
    const nativeToolCallsForAssistant: ChatToolCall[] = [];
    const nativeToolMessages: ChatMessage[] = [];
    const stepToolCalls: AgentToolCall[] = [];

    const appendNativeCall = (
      callId: string,
      call: NonNullable<typeof decision.toolCalls>[number],
      content: string
    ) => {
      nativeToolCallsForAssistant.push({
        id: callId,
        type: "function",
        function: {
          name: call.name,
          arguments: call.rawArguments ?? JSON.stringify(call.arguments || {}),
        },
        ...(call.extra_content ? { extra_content: call.extra_content } : {}),
      });
      nativeToolMessages.push({
        role: "tool",
        tool_call_id: callId,
        name: call.name,
        content: content || "{}",
      });
    };

    for (let idx = 0; idx < decision.toolCalls.length; idx++) {
      const call = decision.toolCalls[idx];
      const toolName = call.name;
      const toolArgs = call.arguments || {};
      const callId = call.id || `call_${state.currentStep}_${idx}`;
      const signature = buildCallSignature(toolName, toolArgs);

      if (state.toolExecutionCount + stepExecutionCount >= state.maxToolExecutions) {
        logger.warn("Max tool executions reached in LangGraph", {
          maxToolExecutions: state.maxToolExecutions,
          executed: state.toolExecutionCount + stepExecutionCount,
        });
        const limitMsg = `Error (rejected): Maximum tool execution limit (${state.maxToolExecutions}) reached. Formulate your Final Answer using the observations already gathered.`;
        if (useNativeFormat) {
          appendNativeCall(callId, call, limitMsg);
        } else {
          newMessages.push({
            role: "user",
            content: `Observation: ${limitMsg}`,
          });
        }
        break;
      }

      if (state.enableLoopDetection !== false && seenCallSignatures.has(signature)) {
        logger.warn("Agent loop detected in LangGraph tool node", {
          toolName,
        });
        const loopMsg = `[System Guardrail] You have already executed tool "${toolName}" with these exact parameters. Do not repeat the same tool call. Formulate your Final Answer or try an alternative approach.`;

        if (useNativeFormat) {
          appendNativeCall(callId, call, loopMsg);
        } else {
          newMessages.push({
            role: "assistant",
            content: `Action: ${toolName}\nAction Input: ${JSON.stringify(toolArgs)}`,
          });
          newMessages.push({
            role: "user",
            content: `Observation: ${loopMsg}`,
          });
        }
        continue;
      }

      seenCallSignatures.add(signature);
      stepExecutionCount++;
      newlyUsedTools.push(toolName);
      newlyCompletedActions.push(toolName);

      const toolResult = await toolExecutor.executeTool(
        toolName,
        toolArgs,
        { ...context, tainted },
        Math.min(10000, remainingTime)
      );

      if (
        toolResult.status === "success" &&
        getToolRegistry().get(toolName)?.readsUntrustedContent
      ) {
        tainted = true;
      }

      const agentToolCall: AgentToolCall = {
        id: callId,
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

      if (useNativeFormat) {
        appendNativeCall(callId, call, observationText);
      } else {
        newMessages.push({
          role: "assistant",
          content: `Action: ${toolName}\nAction Input: ${JSON.stringify(toolArgs)}`,
        });
        newMessages.push({
          role: "user",
          content: `Observation: ${observationText}`,
        });
      }
    }

    if (useNativeFormat && nativeToolCallsForAssistant.length > 0) {
      newMessages.push({
        role: "assistant",
        content: decision.thought || "",
        tool_calls: nativeToolCallsForAssistant,
      });
      newMessages.push(...nativeToolMessages);
    }

    if (stepToolCalls.length > 0) {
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
    }

    return {
      messages: newMessages,
      steps: newSteps,
      observations: newObservations,
      toolsUsed: newlyUsedTools,
      toolExecutionCount: stepExecutionCount,
      completedActions: newlyCompletedActions,
      taintedByUntrustedData: tainted,
    };
  };
}
