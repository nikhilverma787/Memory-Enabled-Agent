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

/**
 * Filters streamed model text so structured JSON/Thought/Action control formats
 * never leak to the client, while plain conversational text and "Final Answer:"
 * payloads stream incrementally as token deltas arrive.
 */
export function createAnswerStreamFilter(onDelta: (delta: string) => void): {
  push: (chunk: string) => void;
  wasSuppressed: () => boolean;
} {
  let mode: "pending" | "stream" | "strip_final_answer" | "suppress" | "react_buffer" = "pending";
  let buffer = "";

  const controlPrefixes = ["```", "{", "thought:", "action:", "final answer:"];

  const emit = (text: string) => {
    if (text.length > 0) onDelta(text);
  };

  return {
    push(chunk: string) {
      if (!chunk || mode === "suppress") return;
      if (mode === "stream") {
        emit(chunk);
        return;
      }

      buffer += chunk;

      if (mode === "strip_final_answer") {
        const leadingMatch = buffer.match(/^final answer:\s*([\s\S]*)$/i);
        if (leadingMatch) {
          const rest = leadingMatch[1];
          if (rest.length > 0) {
            mode = "stream";
            buffer = "";
            emit(rest);
          }
        }
        return;
      }

      if (mode === "react_buffer") {
        if (/\baction:\s*/i.test(buffer)) {
          mode = "suppress";
          buffer = "";
          return;
        }
        const finalIdx = buffer.search(/(?:^|\n)\s*final answer:\s*/i);
        if (finalIdx !== -1) {
          const match = buffer.slice(finalIdx).match(/^(?:\s*\n?\s*)final answer:\s*([\s\S]*)$/i);
          mode = "stream";
          buffer = "";
          if (match?.[1]) emit(match[1]);
        }
        return;
      }

      // mode === "pending"
      const trimmedStart = buffer.trimStart();
      if (!trimmedStart) return;
      const lower = trimmedStart.toLowerCase();

      if (lower.startsWith("{") || lower.startsWith("```")) {
        mode = "suppress";
        buffer = "";
        return;
      }
      if (lower.startsWith("thought:") || lower.startsWith("action:")) {
        if (lower.startsWith("action:")) {
          mode = "suppress";
          buffer = "";
          return;
        }
        mode = "react_buffer";
        return;
      }
      if (lower.startsWith("final answer:")) {
        buffer = trimmedStart;
        const match = buffer.match(/^final answer:\s*([\s\S]*)$/i);
        if (match && match[1].length > 0) {
          mode = "stream";
          buffer = "";
          emit(match[1]);
        } else {
          mode = "strip_final_answer";
        }
        return;
      }

      // Still possibly a control prefix while buffer is shorter than prefix?
      const couldBeControl = controlPrefixes.some(
        (prefix) => prefix.startsWith(lower) || lower.startsWith(prefix)
      );
      if (couldBeControl && lower.length < "final answer:".length) {
        return;
      }

      // Confirmed plain conversational answer -> flush immediately and stream live
      mode = "stream";
      const toFlush = buffer;
      buffer = "";
      emit(toFlush);
    },
    wasSuppressed: () => mode === "suppress" || mode === "react_buffer",
  };
}
