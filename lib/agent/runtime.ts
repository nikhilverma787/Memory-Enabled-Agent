import {
  AgentConfig,
  AgentExecutionResult,
  AgentStep,
  ToolExecutionContext,
} from "./types";
import { ToolRegistry, getToolRegistry } from "./tools/registry";
import { ToolExecutor, getToolExecutor } from "./tools/executor";
import { getLLMRouter, LLMRouter } from "@/lib/llm/router";
import { ChatMessage, TokenUsage } from "@/lib/llm/types";
import { logger } from "@/lib/observability/logger";

export interface RunAgentInput {
  userId: string;
  sessionId: string;
  clientTurnId?: string;
  message: string;
  contextMessages: ChatMessage[];
  config?: AgentConfig;
  signal?: AbortSignal;
}

export class AgentRuntime {
  private registry: ToolRegistry;
  private executor: ToolExecutor;
  private router: LLMRouter;

  constructor(
    registry?: ToolRegistry,
    executor?: ToolExecutor,
    router?: LLMRouter
  ) {
    this.registry = registry || getToolRegistry();
    this.executor = executor || getToolExecutor();
    this.router = router || getLLMRouter();
  }

  async run(input: RunAgentInput): Promise<AgentExecutionResult> {
    const start = Date.now();
    const { userId, sessionId, clientTurnId, contextMessages, config, signal } = input;

    const maxSteps = config?.maxSteps ?? 5;
    const timeoutMs = config?.timeoutMs ?? 30000;
    const enableLoopDetection = config?.enableLoopDetection ?? true;

    const steps: AgentStep[] = [];
    const toolsUsed: string[] = [];
    const totalUsage: TokenUsage = { inputTokens: 0, outputTokens: 0, totalTokens: 0 };

    // 1. Gather Available Tool Catalog
    const availableTools = this.registry.listTools();
    const toolDescriptions = availableTools
      .map(
        (t) =>
          `- ${t.name}: ${t.description}\n  Parameters: ${JSON.stringify(t.inputSchema.properties || {})}`
      )
      .join("\n");

    const agentSystemInstruction = `
You are an intelligent, production-ready AI Assistant equipped with dynamic tools.
When answering the user, you can use the available tools to retrieve facts, inspect history, or manage memories.

Available Tools:
${toolDescriptions}

Tool Calling Format:
If you need to execute a tool, format your response EXACTLY as:
Thought: <Explain what you need and why you are choosing this tool>
Action: <tool_name>
Action Input: <valid JSON object matching tool parameters>

When you have the final answer, or if no tool is required, format your response as:
Thought: <Explain why you have all necessary information>
Final Answer: <Your comprehensive response to the user>
`.trim();

    // 2. Prepare Working Conversation Messages Scratchpad
    const scratchpadMessages: ChatMessage[] = [...contextMessages];

    // Inject agent instructions into the system message or prepend if needed
    const existingSystemIdx = scratchpadMessages.findIndex((m) => m.role === "system");
    if (existingSystemIdx >= 0) {
      scratchpadMessages[existingSystemIdx] = {
        role: "system",
        content: `${scratchpadMessages[existingSystemIdx].content}\n\n${agentSystemInstruction}`,
      };
    } else {
      scratchpadMessages.unshift({
        role: "system",
        content: agentSystemInstruction,
      });
    }

    let finalContent = "";
    let finishReason: "stop" | "max_steps" | "timeout" | "error" = "stop";

    const context: ToolExecutionContext = {
      userId,
      sessionId,
      clientTurnId,
      signal,
    };

    // 3. ReAct Multi-Step Execution Loop
    for (let stepIndex = 1; stepIndex <= maxSteps; stepIndex++) {
      // Check execution timeout
      if (Date.now() - start > timeoutMs || signal?.aborted) {
        finishReason = "timeout";
        finalContent = finalContent || "Execution timed out while processing your request.";
        break;
      }

      logger.debug("Agent execution iteration", {
        step: stepIndex,
        userId,
        sessionId,
      });

      // Query LLM Router
      const response = await this.router.generate({
        messages: scratchpadMessages,
        maxOutputTokens: 1500,
        signal,
      });

      // Accumulate tokens
      if (response.usage) {
        totalUsage.inputTokens = (totalUsage.inputTokens || 0) + (response.usage.inputTokens || 0);
        totalUsage.outputTokens = (totalUsage.outputTokens || 0) + (response.usage.outputTokens || 0);
        totalUsage.totalTokens = (totalUsage.totalTokens || 0) + (response.usage.totalTokens || 0);
      }

      const responseText = response.content.trim();

      // 1. Check for native tool calls or text-based Action:
      let toolName: string | null = null;
      let toolArgs: Record<string, unknown> = {};
      let thought = "Analyzing request...";

      if (response.toolCalls && response.toolCalls.length > 0) {
        const firstCall = response.toolCalls[0];
        toolName = firstCall.function.name;
        try {
          toolArgs = JSON.parse(firstCall.function.arguments);
        } catch {
          toolArgs = {};
        }
        thought = responseText || `Executing tool ${toolName}`;
      } else {
        // Parse Thought & Action from ReAct text format
        const actionMatch = responseText.match(/Action:\s*([a-zA-Z0-9_-]+)/i);
        const actionInputMatch = responseText.match(/Action Input:\s*({[\s\S]*?}|\[[\s\S]*?\]|"[^"]*"|[^\n]+)/i);
        const finalAnswerMatch = responseText.match(/Final Answer:\s*([\s\S]+)/i);

        // If model provided Final Answer or didn't invoke an Action
        if (finalAnswerMatch && !actionMatch) {
          finalContent = finalAnswerMatch[1].trim();
          finishReason = "stop";
          break;
        }

        if (!actionMatch) {
          // No tool action requested; model gave direct response
          finalContent = responseText.replace(/Thought:\s*[\s\S]*?(?=(Final Answer:|$))/i, "").trim() || responseText;
          finishReason = "stop";
          break;
        }

        toolName = actionMatch[1].trim();
        if (actionInputMatch) {
          const rawInput = actionInputMatch[1].trim();
          try {
            toolArgs = JSON.parse(rawInput);
          } catch {
            toolArgs = { query: rawInput, input: rawInput };
          }
        }
        thought = responseText.split(/Action:/i)[0]?.replace(/Thought:/i, "").trim() || "Analyzing request...";
      }

      // Loop Detection: Check if exact same tool & args executed previously
      if (enableLoopDetection && steps.length > 0) {
        const lastStep = steps[steps.length - 1];
        if (
          lastStep.toolCall?.name === toolName &&
          JSON.stringify(lastStep.toolCall.arguments) === JSON.stringify(toolArgs)
        ) {
          logger.warn("Agent loop detected: identical consecutive tool call", {
            toolName,
            stepIndex,
          });
          scratchpadMessages.push({
            role: "assistant",
            content: responseText,
          });
          scratchpadMessages.push({
            role: "user",
            content: `Observation: [System Guardrail] You have already executed "${toolName}" with these exact parameters. Do not repeat the same tool call. Formulate your Final Answer based on the information you have.`,
          });
          continue;
        }
      }

      if (!toolsUsed.includes(toolName)) {
        toolsUsed.push(toolName);
      }

      // Execute Tool Safely via ToolExecutor
      const toolResult = await this.executor.executeTool(
        toolName,
        toolArgs,
        context,
        Math.min(10000, timeoutMs - (Date.now() - start))
      );

      const agentStep: AgentStep = {
        step: stepIndex,
        thought,
        toolCall: {
          name: toolName,
          arguments: toolArgs,
        },
        toolResult,
      };
      steps.push(agentStep);

      // Feed Tool Result Back to Conversation Scratchpad
      const observationText =
        toolResult.status === "success"
          ? JSON.stringify(toolResult.result)
          : `Error: ${toolResult.error || "Tool execution failed"}`;

      scratchpadMessages.push({
        role: "assistant",
        content: responseText,
      });

      scratchpadMessages.push({
        role: "user",
        content: `Observation: ${observationText}`,
      });

      // If maximum steps reached on this iteration
      if (stepIndex === maxSteps) {
        finishReason = "max_steps";
        // Final call asking model to summarize
        scratchpadMessages.push({
          role: "user",
          content: "Maximum execution steps reached. Please synthesize your final response now based on all available observations.",
        });

        const finalGen = await this.router.generate({
          messages: scratchpadMessages,
          maxOutputTokens: 1000,
        });
        finalContent = finalGen.content.replace(/^Final Answer:\s*/i, "").trim();
        break;
      }
    }

    const latencyMs = Date.now() - start;

    return {
      content: finalContent || "Completed turn.",
      steps,
      toolsUsed,
      finishReason,
      usage: totalUsage,
      latencyMs,
    };
  }
}

let defaultAgentRuntime: AgentRuntime | null = null;

export function getAgentRuntime(): AgentRuntime {
  if (!defaultAgentRuntime) {
    defaultAgentRuntime = new AgentRuntime();
  }
  return defaultAgentRuntime;
}
