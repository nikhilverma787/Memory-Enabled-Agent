import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./tests/e2e",
  fullyParallel: false,
  retries: 0,
  workers: 1,
  reporter: "list",
  use: {
    baseURL: process.env.PLAYWRIGHT_TEST_BASE_URL || "http://localhost:3001",
    trace: "off",
    ...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH
      ? {
          launchOptions: {
            executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH,
            args: ["--no-sandbox", "--disable-dev-shm-usage"],
          },
        }
      : process.env.CI
        ? {
            launchOptions: {
              args: ["--no-sandbox", "--disable-dev-shm-usage"],
            },
          }
        : {
            channel: "chrome",
            launchOptions: {
              args: ["--no-sandbox", "--disable-dev-shm-usage"],
            },
          }),
    headless: true,
  },
  webServer: [
    {
      command: "npm run start:backend",
      url: "http://localhost:3000/api/v1/health",
      reuseExistingServer: !process.env.CI,
      timeout: 60000,
      env: {
        PLAYWRIGHT_TEST: "true",
        ALLOW_MOCK_LLM: "true",
        LLM_PROVIDER: "mock",
        EMBEDDING_PROVIDER: "mock",
        AUTH_SECRET: "playwright-test-e2e-secret-key-32b-min-secure",
        DEV_AUTH_SECRET: "playwright-test-e2e-secret-key-32b-min-secure",
      },
    },
    {
      command: "npm run start:frontend",
      url: "http://localhost:3001",
      reuseExistingServer: !process.env.CI,
      timeout: 60000,
      env: {
        NEXT_PUBLIC_API_URL: "http://localhost:3000",
      },
    },
  ],
});
