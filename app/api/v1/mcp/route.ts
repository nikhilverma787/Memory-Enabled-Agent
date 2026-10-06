import crypto from "crypto";
import { NextResponse } from "next/server";
import { requireUser } from "@/lib/auth/require-user";
import { AuthenticationError } from "@/lib/auth/types";
import { ApiError } from "@/lib/api/api-error";
import { enforceRateLimit } from "@/lib/security/rate-limiter";
import { mcpServer, JsonRpcRequest } from "@/lib/modules/mcp/mcp-server";

export async function POST(req: Request) {
  let rpcId: string | number | null = null;
  try {
    const user = await requireUser(req);
    await enforceRateLimit(`mcp:${user.id}`, { maxRequests: 30, windowMs: 60000 });

    let body: unknown;
    try {
      body = await req.json();
    } catch {
      return NextResponse.json(
        { jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error: Invalid JSON" } },
        { status: 400 }
      );
    }

    const existingSessionId = req.headers.get("mcp-session-id");

    // JSON-RPC 2.0 Batch support
    if (Array.isArray(body)) {
      if (body.length === 0) {
        return NextResponse.json(
          {
            jsonrpc: "2.0",
            id: null,
            error: { code: -32600, message: "Invalid empty batch request" },
          },
          { status: 400 }
        );
      }
      const batchResponses = await mcpServer.handleBatch(user.id, body as JsonRpcRequest[]);
      if (batchResponses.length === 0) {
        return new NextResponse(null, { status: 202 });
      }
      const headers: Record<string, string> = {};
      if (existingSessionId) headers["Mcp-Session-Id"] = existingSessionId;
      return NextResponse.json(batchResponses, { status: 200, headers });
    }

    const singleReq = body as JsonRpcRequest;
    rpcId = singleReq?.id ?? null;

    const rpcResponse = await mcpServer.handleRequest(user.id, singleReq);

    // Notifications must receive 202 Accepted with no body
    if (rpcResponse === null) {
      return new NextResponse(null, { status: 202 });
    }

    const headers: Record<string, string> = {};
    if (singleReq?.method === "initialize" && !rpcResponse.error) {
      headers["Mcp-Session-Id"] = existingSessionId || crypto.randomUUID();
    } else if (existingSessionId) {
      headers["Mcp-Session-Id"] = existingSessionId;
    }

    // Streamable HTTP spec: valid JSON-RPC responses (including JSON-RPC errors) return HTTP 200
    return NextResponse.json(rpcResponse, { status: 200, headers });
  } catch (err: unknown) {
    if (err instanceof AuthenticationError) {
      return NextResponse.json(
        {
          jsonrpc: "2.0",
          id: rpcId,
          error: { code: -32001, message: "Unauthorized: Invalid or missing token" },
        },
        { status: 401 }
      );
    }
    if (err instanceof ApiError && err.statusCode === 429) {
      const retryAfter =
        err.details && typeof err.details === "object" && "retryAfterSeconds" in err.details
          ? String((err.details as { retryAfterSeconds: number }).retryAfterSeconds)
          : "60";
      return NextResponse.json(
        { jsonrpc: "2.0", id: rpcId, error: { code: -32029, message: err.message } },
        { status: 429, headers: { "Retry-After": retryAfter } }
      );
    }

    const message = err instanceof Error ? err.message : "Internal error occurred";
    return NextResponse.json(
      { jsonrpc: "2.0", id: rpcId, error: { code: -32603, message } },
      { status: 500 }
    );
  }
}

export async function DELETE(req: Request) {
  try {
    await requireUser(req);
    return new NextResponse(null, { status: 204 });
  } catch (err: unknown) {
    if (err instanceof AuthenticationError) {
      return NextResponse.json(
        { jsonrpc: "2.0", id: null, error: { code: -32001, message: "Unauthorized" } },
        { status: 401 }
      );
    }
    return NextResponse.json({ error: "Internal error" }, { status: 500 });
  }
}
