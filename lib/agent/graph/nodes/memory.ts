import { AgentStateType, AgentStateUpdate } from "../state";
import { extractAndSaveMemoriesInline } from "@/lib/agent/memory-extractor";
import { logger } from "@/lib/observability/logger";

export async function memoryExtractionNode(
  state: AgentStateType
): Promise<AgentStateUpdate> {
  if (!state.userId || !state.sessionId || !state.finalResponse) {
    return {};
  }

  try {
    // Extract durable facts, detect duplicates, and supersede outdated facts inline
    await extractAndSaveMemoriesInline({
      userId: state.userId,
      sessionId: state.sessionId,
      userMessage: state.objective,
      assistantMessage: state.finalResponse,
    });
  } catch (err) {
    // Non-fatal by design: memory extraction failure must never invalidate chat response
    logger.warn("Non-fatal memory extraction error in LangGraph memory node", {
      userId: state.userId,
      sessionId: state.sessionId,
      error: err,
    });
  }

  return {};
}
