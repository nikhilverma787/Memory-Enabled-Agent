import { AgentStateType, AgentStateUpdate } from "../state";
import { ToolRegistry, getToolRegistry } from "@/lib/agent/tools/registry";
import { ChatMessage } from "@/lib/llm/types";

export function buildAgentSystemInstruction(registry?: ToolRegistry): string {
  const toolRegistry = registry || getToolRegistry();
  const availableTools = toolRegistry.listTools({ includeInternal: false });
  const toolDescriptions = availableTools.map((t) => `- ${t.name}: ${t.description}`).join("\n");

  return `
You are an autonomous, memory-enabled AI Agent. You understand user goals, decide when tools or memories are necessary, observe results, and evaluate progress toward completing the user's objective.

Available Tools:
${toolDescriptions}

Execution Guidelines:
1. Tool Economy & Direct Execution:
   - For simple conversational queries (e.g. greetings, common knowledge), answer directly without invoking tools.
   - GMAIL TOOL RESTRICTION: Do NOT invoke ANY Gmail tools (such as 'gmail_search_emails', 'gmail_get_email', 'gmail_create_draft', etc.) unless the user explicitly mentions words like "email", "mail", "gmail", "inbox", or semantically requests to read, pull, check, search, draft, or access their email account. If the user does not request email-related operations, never call Gmail tools.
   - When requested to check, search, or read user's emails, invoke ONLY 'gmail_search_emails'. Do NOT invoke 'search_conversation_history' or 'retrieve_memories' simultaneously.
   - 'gmail_search_emails' already returns sender, recipient, subject, date, snippet, and bodyText preview. Formulate your final answer immediately after the search observation. Do NOT make redundant repeat searches or secondary tool calls unless requested.
   - When requested to write or send an email, ALWAYS invoke 'gmail_create_draft' first. Present the recipient, subject, and body clearly to the user and explain that explicit user approval is required before the email is sent. Never claim an email was sent before approval.
   - When exact calculations or arithmetic are required, invoke 'calculate'.
   - Only call 'search_conversation_history' if the user asks about a past conversation from another session.
   - Only call 'manage_memory' or 'retrieve_memories' if the user explicitly asks to recall, store, or forget a memory.
   - Do NOT invoke multiple tools in parallel unless the user explicitly requested multiple distinct tasks.
2. Information Sufficiency & Clarification:
   - If the user's objective lacks essential parameters or is genuinely ambiguous, you may ask a clarification question.
   - Do NOT invent facts or guess values when tool observation or user input is missing.
3. Multi-Step Evaluation:
   - Once tool observation provides the answer to the user's objective, do not call more tools. Synthesize your final response immediately.
4. Response Format:
   - If invoking tools natively, emit structured tool calls.
   - If using text fallback:
     Thought: <Your reasoning about what information is needed and next steps>
     Action: <tool_name>
     Action Input: <valid JSON object for tool parameters>
   - When finished:
     Thought: <Why all requirements are met>
     Final Answer: <Your comprehensive response to the user>
   - If clarification is required:
     Thought: <Explain what information is missing>
     Clarification: <Your specific question to the user>
`.trim();
}

export function createUnderstandObjectiveNode(registry?: ToolRegistry) {
  const toolRegistry = registry || getToolRegistry();

  return async function understandObjective(state: AgentStateType): Promise<AgentStateUpdate> {
    const agentSystemInstruction = buildAgentSystemInstruction(toolRegistry);

    // Replace existing system prompt or prepend one without duplicating messages via the append reducer
    const currentMessages: ChatMessage[] = [...(state.messages || [])];
    const systemIdx = currentMessages.findIndex((m) => m.role === "system");

    if (systemIdx >= 0) {
      currentMessages[systemIdx] = {
        role: "system",
        content: `${currentMessages[systemIdx].content}\n\n${agentSystemInstruction}`,
      };
      return {
        messages: { replace: currentMessages },
        status: "in_progress",
        startTime: state.startTime || Date.now(),
      };
    } else {
      return {
        messages: {
          replace: [{ role: "system", content: agentSystemInstruction }, ...currentMessages],
        },
        status: "in_progress",
        startTime: state.startTime || Date.now(),
      };
    }
  };
}
