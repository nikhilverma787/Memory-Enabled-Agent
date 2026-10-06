import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";

function getAllowedOrigins(): Set<string> {
  const raw = process.env.CORS_ALLOWED_ORIGINS || "";
  const origins = raw
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

  if (origins.length === 0) {
    const appUrl = process.env.NEXT_PUBLIC_APP_URL || "http://localhost:3001";
    origins.push(appUrl);
    if (process.env.NODE_ENV !== "production") {
      origins.push("http://localhost:3000", "http://127.0.0.1:3001", "http://127.0.0.1:3000");
    }
  }
  return new Set(origins);
}

export function middleware(request: NextRequest) {
  const requestOrigin = request.headers.get("origin");
  const allowedOrigins = getAllowedOrigins();
  const isAllowedOrigin = Boolean(requestOrigin && allowedOrigins.has(requestOrigin));

  // Handle CORS preflight requests
  if (request.method === "OPTIONS") {
    const headers: Record<string, string> = {
      "Access-Control-Allow-Methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type, Authorization, x-request-id, mcp-session-id",
      "Access-Control-Max-Age": "86400",
      Vary: "Origin",
    };
    if (isAllowedOrigin && requestOrigin) {
      headers["Access-Control-Allow-Origin"] = requestOrigin;
      headers["Access-Control-Allow-Credentials"] = "true";
    }
    return new NextResponse(null, { status: 204, headers });
  }

  const response = NextResponse.next();
  response.headers.set("Vary", "Origin");
  if (isAllowedOrigin && requestOrigin) {
    response.headers.set("Access-Control-Allow-Origin", requestOrigin);
    response.headers.set("Access-Control-Allow-Credentials", "true");
    response.headers.set("Access-Control-Allow-Methods", "GET, POST, PUT, PATCH, DELETE, OPTIONS");
    response.headers.set("Access-Control-Allow-Headers", "Content-Type, Authorization, x-request-id, mcp-session-id");
  }

  return response;
}

export const config = {
  matcher: ["/api/:path*"],
};
