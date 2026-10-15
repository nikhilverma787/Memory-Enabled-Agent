import { NextRequest, NextResponse } from "next/server";

export const dynamic = "force-dynamic";
export const maxDuration = 120; // 120 seconds timeout for agent LLM multi-step reasoning

const BACKEND_URL = (
  process.env.API_PROXY_TARGET ||
  process.env.NEXT_PUBLIC_API_URL ||
  "http://localhost:3000"
).replace(/\/$/, "");

async function proxyRequest(req: NextRequest, pathParams: Promise<{ path: string[] }>) {
  const { path } = await pathParams;
  const targetUrl = `${BACKEND_URL}/api/v1/${path.join("/")}${req.nextUrl.search}`;

  const forwardHeaders = new Headers();
  let correlationId = req.headers.get("x-correlation-id") || req.headers.get("x-request-id");
  if (!correlationId) {
    correlationId = `proxy-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  }
  forwardHeaders.set("x-correlation-id", correlationId);
  forwardHeaders.set("x-request-id", correlationId);

  req.headers.forEach((value, key) => {
    const lowerKey = key.toLowerCase();
    if (
      lowerKey !== "host" &&
      lowerKey !== "connection" &&
      lowerKey !== "content-length" &&
      lowerKey !== "x-forwarded-for" &&
      lowerKey !== "x-real-ip" &&
      lowerKey !== "x-correlation-id" &&
      lowerKey !== "x-request-id"
    ) {
      forwardHeaders.set(key, value);
    }
  });

  const body = req.method !== "GET" && req.method !== "HEAD" ? await req.arrayBuffer() : undefined;

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 120000);
  const onAbort = () => controller.abort();
  req.signal?.addEventListener("abort", onAbort, { once: true });

  try {
    const res = await fetch(targetUrl, {
      method: req.method,
      headers: forwardHeaders,
      body,
      signal: controller.signal,
      redirect: "manual",
    });

    clearTimeout(timeoutId);

    const responseHeaders = new Headers();
    if (typeof res.headers.getSetCookie === "function") {
      const cookies = res.headers.getSetCookie();
      for (const cookie of cookies) {
        responseHeaders.append("set-cookie", cookie);
      }
    }
    res.headers.forEach((value, key) => {
      if (key.toLowerCase() !== "set-cookie") {
        responseHeaders.append(key, value);
      }
    });
    responseHeaders.set("x-correlation-id", correlationId);

    const contentType = res.headers.get("content-type") || "";
    if (contentType.includes("text/event-stream") && res.body) {
      return new NextResponse(res.body, {
        status: res.status,
        statusText: res.statusText,
        headers: responseHeaders,
      });
    }

    const resBody = await res.arrayBuffer();
    req.signal?.removeEventListener("abort", onAbort);
    return new NextResponse(resBody, {
      status: res.status,
      statusText: res.statusText,
      headers: responseHeaders,
    });
  } catch (err: unknown) {
    clearTimeout(timeoutId);
    req.signal?.removeEventListener("abort", onAbort);
    const errorMsg = err instanceof Error ? err.message : "Proxy request failed";
    return NextResponse.json(
      { error: { message: errorMsg, code: "GATEWAY_TIMEOUT" } },
      { status: 504 }
    );
  }
}

export const GET = (req: NextRequest, ctx: { params: Promise<{ path: string[] }> }) =>
  proxyRequest(req, ctx.params);
export const POST = (req: NextRequest, ctx: { params: Promise<{ path: string[] }> }) =>
  proxyRequest(req, ctx.params);
export const PUT = (req: NextRequest, ctx: { params: Promise<{ path: string[] }> }) =>
  proxyRequest(req, ctx.params);
export const PATCH = (req: NextRequest, ctx: { params: Promise<{ path: string[] }> }) =>
  proxyRequest(req, ctx.params);
export const DELETE = (req: NextRequest, ctx: { params: Promise<{ path: string[] }> }) =>
  proxyRequest(req, ctx.params);
