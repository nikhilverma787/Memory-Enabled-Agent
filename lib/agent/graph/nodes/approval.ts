import { AgentStateType, AgentStateUpdate } from "../state";
import { interrupt } from "@langchain/langgraph";

export async function approvalNode(
  state: AgentStateType
): Promise<AgentStateUpdate> {
  const toolCalls = state.currentDecision?.toolCalls || [];
  const actionSummary = toolCalls
    .map((tc) => `${tc.name}(${JSON.stringify(tc.arguments)})`)
    .join(", ");

  // Interrupt graph execution waiting for user authorization
  const response = interrupt({
    question: `Approval requested to execute sensitive action(s): ${actionSummary}`,
    action: actionSummary,
  }) as { approved?: boolean } | boolean | undefined;

  const isApproved = typeof response === "boolean" ? response : !!response?.approved;

  if (!isApproved) {
    return {
      status: "completed",
      finishReason: "stop",
      userApproval: false,
      finalResponse: "Action was cancelled as user approval was not granted.",
    };
  }

  return {
    userApproval: true,
    status: "in_progress",
  };
}
