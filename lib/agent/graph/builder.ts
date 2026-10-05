import { StateGraph, START, END, BaseCheckpointSaver } from "@langchain/langgraph";
import { AgentStateAnnotation, AgentStateType } from "./state";
import { createUnderstandObjectiveNode } from "./nodes/understand";
import { createDecisionNode } from "./nodes/decision";
import { createToolInvocationNode } from "./nodes/tools";
import { clarificationNode } from "./nodes/clarification";
import { approvalNode } from "./nodes/approval";
import { createCompleteTaskNode } from "./nodes/complete";
import { memoryExtractionNode } from "./nodes/memory";
import { ToolRegistry } from "@/lib/agent/tools/registry";
import { ToolExecutor } from "@/lib/agent/tools/executor";
import { LLMRouter } from "@/lib/llm/router";

export interface BuildGraphOptions {
  registry?: ToolRegistry;
  executor?: ToolExecutor;
  router?: LLMRouter;
  checkpointer?: BaseCheckpointSaver;
}

export function buildAgentGraph(options: BuildGraphOptions = {}) {
  const understandNode = createUnderstandObjectiveNode(options.registry);
  const decisionNode = createDecisionNode(options.registry, options.router);
  const toolNode = createToolInvocationNode(options.executor);
  const completeNode = createCompleteTaskNode(options.router);

  function routeAfterDecision(state: AgentStateType): string {
    if (state.status === "timeout" || state.status === "max_steps" || state.status === "error") {
      return "complete_task";
    }

    const decision = state.currentDecision;

    if (decision?.type === "clarification") {
      return "clarification";
    }

    if (decision?.type === "tool_call" && decision.toolCalls && decision.toolCalls.length > 0) {
      // Check if any tool requires sensitive approval
      const sensitiveTools = [
        "delete_memory",
        "system_execute",
        "gmail_send_email",
        "gmail_trash_email",
        "gmail_delete_label",
      ];
      const needsApproval = decision.toolCalls.some((tc) => sensitiveTools.includes(tc.name));

      if (needsApproval && state.userApproval !== true) {
        return "approval";
      }

      return "invoke_tools";
    }

    return "complete_task";
  }

  function routeAfterTools(state: AgentStateType): string {
    if (state.status === "timeout" || state.status === "max_steps" || state.status === "error") {
      return "complete_task";
    }

    if (state.currentStep >= state.maxSteps) {
      return "complete_task";
    }

    // Continue the iterative decision loop with new observations
    return "agent_decision";
  }

  function routeAfterApproval(state: AgentStateType): string {
    if (state.userApproval === true) {
      return "invoke_tools";
    }
    return "complete_task";
  }

  const workflow = new StateGraph(AgentStateAnnotation)
    .addNode("understand_objective", understandNode)
    .addNode("agent_decision", decisionNode)
    .addNode("invoke_tools", toolNode)
    .addNode("clarification", clarificationNode)
    .addNode("approval", approvalNode)
    .addNode("complete_task", completeNode)
    .addNode("memory_extraction", memoryExtractionNode)

    // Edges
    .addEdge(START, "understand_objective")
    .addEdge("understand_objective", "agent_decision")
    .addConditionalEdges("agent_decision", routeAfterDecision, [
      "invoke_tools",
      "clarification",
      "approval",
      "complete_task",
    ])
    .addConditionalEdges("invoke_tools", routeAfterTools, [
      "agent_decision",
      "complete_task",
    ])
    .addConditionalEdges("approval", routeAfterApproval, [
      "invoke_tools",
      "complete_task",
    ])
    .addEdge("clarification", "complete_task")
    .addEdge("complete_task", "memory_extraction")
    .addEdge("memory_extraction", END);

  return workflow.compile({
    checkpointer: options.checkpointer,
  });
}
