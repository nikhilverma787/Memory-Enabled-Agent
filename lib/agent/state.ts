import { AgentExecutionState, AgentStep } from "./types";

export class AgentStateTracker implements AgentExecutionState {
  public objective: string;
  public constraints: string[] = [];
  public steps: AgentStep[] = [];
  public toolsUsed: string[] = [];
  public completedActions: string[] = [];
  public observations: Array<{ toolName: string; result: unknown; isError?: boolean }> = [];
  public status: "in_progress" | "completed" | "needs_clarification" | "needs_approval" | "max_steps" | "timeout" | "error" = "in_progress";
  public remainingWork?: string;

  constructor(objective: string, constraints: string[] = []) {
    this.objective = objective;
    this.constraints = constraints;
  }

  public addStep(step: AgentStep): void {
    this.steps.push(step);
    if (step.toolCall && !this.toolsUsed.includes(step.toolCall.name)) {
      this.toolsUsed.push(step.toolCall.name);
    }
    if (step.toolCalls) {
      for (const tc of step.toolCalls) {
        if (!this.toolsUsed.includes(tc.name)) {
          this.toolsUsed.push(tc.name);
        }
      }
    }
  }

  public addObservation(toolName: string, result: unknown, isError = false): void {
    this.observations.push({ toolName, result, isError });
    this.completedActions.push(toolName);
  }

  public isRepeatedCall(toolName: string, args: Record<string, unknown>, limit = 2): boolean {
    const stringifiedArgs = JSON.stringify(args);
    let consecutiveCount = 0;

    for (let i = this.steps.length - 1; i >= 0; i--) {
      const step = this.steps[i];
      if (
        step.toolCall &&
        step.toolCall.name === toolName &&
        JSON.stringify(step.toolCall.arguments) === stringifiedArgs
      ) {
        consecutiveCount++;
      } else {
        break;
      }
    }

    return consecutiveCount >= limit;
  }

  public toScratchpadSummary(): string {
    if (this.observations.length === 0) {
      return "";
    }

    const lines: string[] = ["### Execution Progress & Prior Observations:"];
    for (let i = 0; i < this.observations.length; i++) {
      const obs = this.observations[i];
      const preview = typeof obs.result === "string"
        ? obs.result
        : JSON.stringify(obs.result);
      lines.push(`${i + 1}. [${obs.toolName}]: ${preview.slice(0, 1000)}`);
    }
    return lines.join("\n");
  }
}
