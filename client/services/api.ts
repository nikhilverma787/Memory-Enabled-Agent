/**
 * Frontend API Service Configuration
 * Provides configurable base URL and endpoints for interacting with the backend API.
 */

export const BACKEND_API_BASE_URL =
  process.env.NEXT_PUBLIC_API_URL || "http://localhost:3000";

export function getApiUrl(path: string): string {
  const cleanPath = path.startsWith("/") ? path : `/${path}`;
  // In the browser, relative paths use Next.js rewrites to proxy to backend
  if (typeof window !== "undefined") {
    return cleanPath;
  }
  // Server-side rendering calls the backend origin directly
  return `${BACKEND_API_BASE_URL}${cleanPath}`;
}
