import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";

export function middleware(request: NextRequest) {
  const { pathname } = request.nextUrl;

  const isProtectedRoute =
    pathname.startsWith("/chat") || pathname.startsWith("/settings");

  const hasSessionToken =
    request.cookies.has("session_token") || request.cookies.has("sb-access-token");

  if (isProtectedRoute && !hasSessionToken) {
    const loginUrl = new URL("/login", request.url);
    loginUrl.searchParams.set("from", pathname);
    return NextResponse.redirect(loginUrl);
  }

  // Redirect logged in user from /login or /signup to /chat
  if ((pathname === "/login" || pathname === "/signup") && hasSessionToken) {
    return NextResponse.redirect(new URL("/chat", request.url));
  }

  return NextResponse.next();
}

export const config = {
  matcher: ["/chat/:path*", "/settings/:path*", "/login", "/signup"],
};
