import { NextResponse } from "next/server";
import { requireUser } from "@/lib/auth/require-user";
import { AuthenticationError } from "@/lib/auth/types";
import { ApiError } from "@/lib/api/api-error";
import { enforceRateLimit } from "@/lib/security/rate-limiter";
import { mcpServer } from "@/lib/modules/mcp/mcp-server";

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

    if (Array.isArray(body) && body.length === 0) {
      return NextResponse.json(
        {
          jsonrpc: "2.0",
          id: null,
          error: { code: -32600, message: "Invalid empty batch request" },
        },
        { status: 400 }
      );
    }

    if (body && typeof body === "object" && !Array.isArray(body)) {
      rpcId = (body as { id?: string | number | null }).id ?? null;
    }

    const sdkResponse = await mcpServer.handleHttpRequest(user.id, req, body);
    return sdkResponse as unknown as NextResponse;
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

export async function GET(req: Request) {
  try {
    const user = await requireUser(req);
    const sdkResponse = await mcpServer.handleHttpRequest(user.id, req);
    return sdkResponse as unknown as NextResponse;
  } catch (err: unknown) {
    if (err instanceof AuthenticationError) {
      return NextResponse.json({ error: { code: "UNAUTHORIZED" } }, { status: 401 });
    }
    return NextResponse.json({ error: { code: "INTERNAL_ERROR" } }, { status: 500 });
  }
}

export async function DELETE(req: Request) {
  try {
    await requireUser(req);
    return new NextResponse(null, { status: 204 });
  } catch (err: unknown) {
    if (err instanceof AuthenticationError) {
      return NextResponse.json({ error: { code: "UNAUTHORIZED" } }, { status: 401 });
    }
    return NextResponse.json({ error: { code: "INTERNAL_ERROR" } }, { status: 500 });
  }
}
