import { NextResponse } from "next/server";
import { requireUser } from "@/lib/auth/require-user";
import { AuthenticationError } from "@/lib/auth/types";
import { mcpServer, JsonRpcRequest } from "@/lib/modules/mcp/mcp-server";

export async function POST(req: Request) {
  let rpcId: string | number | null = null;
  try {
    const user = await requireUser(req);
    const body = (await req.json()) as JsonRpcRequest;
    rpcId = body.id ?? null;

    const rpcResponse = await mcpServer.handleRequest(user.id, body);

    if (rpcResponse.error) {
      const httpStatus =
        rpcResponse.error.code === -32600 || rpcResponse.error.code === -32602
          ? 400
          : rpcResponse.error.code === -32601
          ? 404
          : 500;
      return NextResponse.json(rpcResponse, { status: httpStatus });
    }

    return NextResponse.json(rpcResponse, { status: 200 });
  } catch (err: unknown) {
    if (err instanceof AuthenticationError) {
      return NextResponse.json(
        { jsonrpc: "2.0", id: rpcId, error: { code: -32001, message: "Unauthorized: Invalid or missing token" } },
        { status: 401 }
      );
    }

    const message = err instanceof Error ? err.message : "Internal error occurred";
    return NextResponse.json(
      { jsonrpc: "2.0", id: rpcId, error: { code: -32603, message } },
      { status: 500 }
    );
  }
}
