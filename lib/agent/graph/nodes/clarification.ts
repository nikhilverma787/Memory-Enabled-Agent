import { AgentStateType, AgentStateUpdate } from "../state";

export async function clarificationNode(
  state: AgentStateType
): Promise<AgentStateUpdate> {
  const decision = state.currentDecision;
  const question =
    decision?.clarificationQuestion ||
    decision?.response ||
    "Could you please clarify your request?";

  return {
    status: "needs_clarification",
    finishReason: "clarification",
    clarificationQuestion: question,
    finalResponse: question,
  };
}
