import { getToolRegistry } from "@/lib/agent/tools/registry";

export const MCP_TOOLS = getToolRegistry().listTools();

export { getToolRegistry };
