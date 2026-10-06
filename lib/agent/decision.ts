import { AgentDecision } from "./types";
import { GenerateResult } from "@/lib/llm/types";

/**
 * Parses and validates an autonomous decision from an LLM response.
 * Prioritizes:
 * 1. Native Provider Function Calls (Gemini/OpenAI toolCalls)
 * 2. Structured JSON decision format
 * 3. Text-based ReAct fallback (Action / Final Answer / Clarification)
 * 4. Direct conversational response
 */
export function parseAgentDecision(response: GenerateResult): AgentDecision {
  const content = (response.content || "").trim();

  // 1. Native Function / Tool Calling from Provider
  if (response.toolCalls && response.toolCalls.length > 0) {
    const parsedCalls = response.toolCalls.map((tc) => {
      let args: Record<string, unknown> = {};
      try {
        args =
          typeof tc.function.arguments === "string"
            ? JSON.parse(tc.function.arguments)
            : tc.function.arguments || {};
      } catch {
        args = {};
      }
      return {
        id: tc.id,
        name: tc.function.name,
        arguments: args,
        ...(typeof tc.function.arguments === "string"
          ? { rawArguments: tc.function.arguments }
          : {}),
        ...(tc.extra_content ? { extra_content: tc.extra_content } : {}),
      };
    });

    return {
      type: "tool_call",
      thought: content || undefined,
      usedNativeToolCalls: true,
      toolCalls: parsedCalls,
    };
  }

  // 2. Structured JSON Decision Block (e.g. ```json { "type": "tool_call", ... } ``` or raw JSON)
  const jsonMatch =
    content.match(/```(?:json)?\s*(\{[\s\S]*?\})\s*```/) || content.match(/^(\{[\s\S]*\})$/);
  if (jsonMatch) {
    try {
      const parsed = JSON.parse(jsonMatch[1]);
      if (parsed && typeof parsed === "object") {
        if (parsed.type === "tool_call" && Array.isArray(parsed.toolCalls)) {
          return {
            type: "tool_call",
            thought: parsed.thought,
            toolCalls: parsed.toolCalls,
          };
        }
        if (parsed.action && typeof parsed.action === "string") {
          return {
            type: "tool_call",
            thought: parsed.thought,
            toolCalls: [
              {
                name: parsed.action,
                arguments: (parsed.actionInput || parsed.arguments || {}) as Record<
                  string,
                  unknown
                >,
              },
            ],
          };
        }
        if (parsed.type === "clarification" || parsed.clarificationQuestion) {
          return {
            type: "clarification",
            thought: parsed.thought,
            clarificationQuestion:
              parsed.clarificationQuestion || parsed.question || parsed.message,
            response: parsed.clarificationQuestion || parsed.question || parsed.message,
          };
        }
        if (parsed.type === "response" && parsed.content) {
          return {
            type: "response",
            thought: parsed.thought,
            response: parsed.content,
          };
        }
      }
    } catch {
      // Non-fatal, fall through to text parsing
    }
  }

  // 3. Text ReAct Format Parsing (Action: ... Action Input: ...)
  const actionMatch = content.match(/Action:\s*([a-zA-Z0-9_-]+)/i);
  const actionInputMatch = content.match(
    /Action Input:\s*({[\s\S]*?}|\[[\s\S]*?\]|"[^"]*"|[^\n]+)/i
  );
  const finalAnswerMatch = content.match(/Final Answer:\s*([\s\S]+)/i);
  const clarificationMatch = content.match(/Clarification:\s*([\s\S]+)/i);

  if (clarificationMatch && !actionMatch) {
    return {
      type: "clarification",
      clarificationQuestion: clarificationMatch[1].trim(),
      response: clarificationMatch[1].trim(),
    };
  }

  if (finalAnswerMatch && !actionMatch) {
    const thought = content
      .split(/Final Answer:/i)[0]
      ?.replace(/Thought:/i, "")
      .trim();
    return {
      type: "response",
      thought: thought || undefined,
      response: finalAnswerMatch[1].trim(),
    };
  }

  if (actionMatch) {
    const toolName = actionMatch[1].trim();
    let toolArgs: Record<string, unknown> = {};

    if (actionInputMatch) {
      const rawInput = actionInputMatch[1].trim();
      try {
        toolArgs = JSON.parse(rawInput);
      } catch {
        toolArgs = { query: rawInput, input: rawInput };
      }
    }

    const thought = content
      .split(/Action:/i)[0]
      ?.replace(/Thought:/i, "")
      .trim();

    return {
      type: "tool_call",
      thought: thought || undefined,
      toolCalls: [
        {
          name: toolName,
          arguments: toolArgs,
        },
      ],
    };
  }

  // 4. Default: Direct Conversational Response
  const cleanResponse =
    content
      .replace(/^Thought:\s*[\s\S]*?(?=(Final Answer:|$))/i, "")
      .replace(/^Final Answer:\s*/i, "")
      .trim() || content;

  return {
    type: "response",
    response: cleanResponse,
  };
}
