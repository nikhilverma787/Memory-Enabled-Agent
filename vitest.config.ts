import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import path from "path";
import dotenv from "dotenv";

dotenv.config({ path: ".env.local" });
dotenv.config();

export default defineConfig({
  plugins: [react()],
  test: {
    environment: "node",
    globals: true,
    setupFiles: [],
    include: ["tests/unit/**/*.test.{ts,tsx}", "tests/integration/**/*.test.ts"],
    env: {
      LLM_PROVIDER: "mock",
      EMBEDDING_PROVIDER: "mock",
      NODE_ENV: "test",
      AUTH_SECRET: "vitest-local-auth-secret-key-minimum-32-bytes",
      DEV_AUTH_SECRET: "vitest-local-auth-secret-key-minimum-32-bytes",
      ENCRYPTION_SECRET: "vitest-local-encryption-secret-min-32-bytes",
    },
  },
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./"),
    },
  },
});
