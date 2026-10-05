/**
 * Canonical Frontend API Service Re-export
 * Keeps backward compatibility for legacy imports while providing the centralized typed ApiClient.
 */

export * from "./api-client";
export { apiClient as default } from "./api-client";

export const BACKEND_API_BASE_URL =
  process.env.NEXT_PUBLIC_API_URL || "http://localhost:3000";

export function getApiUrl(path: string): string {
  const cleanPath = path.startsWith("/") ? path : `/${path}`;
  if (typeof window !== "undefined") {
    return cleanPath;
  }
  return `${BACKEND_API_BASE_URL}${cleanPath}`;
}
