import { test, expect } from "@playwright/test";

test.describe("Conversational AI Full User Journey", () => {
  const testEmail = `e2e_user_${Date.now()}@example.com`;
  const testPassword = "securePassword123!";

  test("should sign up, chat, persist history on refresh, manage memories, and log out", async ({
    page,
  }) => {
    // 1. Visit signup page
    await page.goto("/signup");
    await expect(page.locator("h1")).toContainText("Create an account");

    // 2. Fill registration form
    await page.fill('input[type="email"]', testEmail);
    await page.fill('input[type="password"]', testPassword);
    await page.click('button[type="submit"]');

    // 3. User should be redirected to /chat
    await page.waitForURL("**/chat", { timeout: 15000 });
    await expect(page.locator("h1")).toContainText("Memory-Enabled Conversational AI");

    // 4. Send initial message
    const textarea = page.locator("textarea");
    await textarea.fill("Explain how to read a CSV file in Python.");
    await page.keyboard.press("Enter");

    // 5. Lands on /chat/[sessionId]
    await page.waitForURL(/\/chat\/[0-9a-fA-F-]+/, { timeout: 15000 });

    // 6. Verify user message and assistant response appear in chat area
    await expect(
      page.getByText("Explain how to read a CSV file in Python.", { exact: true })
    ).toBeVisible({ timeout: 15000 });
    await expect(page.getByText(/Mock response to:|csv\.reader/i).first()).toBeVisible({
      timeout: 15000,
    });

    // 7. Verify session appears in sidebar
    await expect(page.locator("aside")).toBeVisible();
    await expect(page.locator("aside").getByText(/Explain how to read a CSV/i)).toBeVisible({
      timeout: 10000,
    });

    // 8. Refresh browser and verify saved messages reload from PostgreSQL without losing context
    await page.reload();
    await expect(
      page.getByText("Explain how to read a CSV file in Python.", { exact: true })
    ).toBeVisible({ timeout: 10000 });
    await expect(page.getByText(/Mock response to:|csv\.reader/i).first()).toBeVisible({
      timeout: 10000,
    });

    // 9. Send a follow-up message in the same session
    await page.fill("textarea", "Can you show another example?");
    await page.keyboard.press("Enter");
    await expect(page.getByText("Can you show another example?", { exact: true })).toBeVisible({
      timeout: 10000,
    });

    // 10. Visit Memory Settings page
    await page.goto("/settings/memory");
    await expect(page.locator("h1")).toContainText("Long-Term Memories");

    // Add a memory
    await page.click('button:has-text("Add Memory")');
    await page.fill('textarea[placeholder*="Prefers Python"]', "Prefers TypeScript and Python");
    await page.click('form button[type="submit"]:has-text("Add Memory")');

    // Verify memory appears in list
    await expect(page.locator("text=Prefers TypeScript and Python")).toBeVisible({
      timeout: 10000,
    });

    // Delete the memory
    await page.click('button[title="Delete memory"]');
    await expect(page.locator("text=Prefers TypeScript and Python")).not.toBeVisible({
      timeout: 10000,
    });

    // 11. Visit Account page and logout
    await page.goto("/settings/account");
    await expect(page.locator("h1")).toContainText("Account Settings");
    await expect(page.locator("main").getByText(testEmail)).toBeVisible();

    await page.click('button:has-text("Log out")');
    await page.waitForURL("**/login", { timeout: 15000 });
    await expect(page.locator("h1")).toContainText("Welcome back");
  });

  test("should enforce strict multi-user isolation between Alice and Bob", async ({ browser }) => {
    const aliceEmail = `alice_e2e_${Date.now()}@example.com`;
    const bobEmail = `bob_e2e_${Date.now()}@example.com`;
    const password = "securePassword123!";

    // Context 1: Alice's browser session
    const aliceContext = await browser.newContext();
    const alicePage = await aliceContext.newPage();

    await alicePage.goto("/signup");
    await alicePage.fill('input[type="email"]', aliceEmail);
    await alicePage.fill('input[type="password"]', password);
    await alicePage.click('button[type="submit"]');
    await alicePage.waitForURL("**/chat", { timeout: 15000 });

    // Alice creates a private session
    await alicePage.fill("textarea", "Alice Confidential Secret: Project Alpha Launch Date");
    await alicePage.keyboard.press("Enter");
    await alicePage.waitForURL(/\/chat\/[0-9a-fA-F-]+/, { timeout: 15000 });
    await expect(
      alicePage.getByText("Alice Confidential Secret: Project Alpha Launch Date", { exact: true })
    ).toBeVisible({ timeout: 15000 });
    const aliceUrl = alicePage.url();
    const aliceSessionId = aliceUrl.split("/chat/")[1]?.split("?")[0];
    expect(aliceSessionId).toBeTruthy();

    // Context 2: Bob's separate browser session
    const bobContext = await browser.newContext();
    const bobPage = await bobContext.newPage();

    await bobPage.goto("/signup");
    await bobPage.fill('input[type="email"]', bobEmail);
    await bobPage.fill('input[type="password"]', password);
    await bobPage.click('button[type="submit"]');
    await bobPage.waitForURL("**/chat", { timeout: 15000 });

    // Bob visits /settings/memory -> Must NOT see any Alice memories
    await bobPage.goto("/settings/memory");
    await expect(bobPage.locator("text=No memories found")).toBeVisible({ timeout: 10000 });
    await expect(bobPage.locator("text=Project Alpha")).not.toBeVisible();

    // Bob visits /chat -> Must NOT see Alice's session in sidebar
    await bobPage.goto("/chat");
    await expect(bobPage.locator("aside").getByText(/Project Alpha/i)).not.toBeVisible();
    await expect(bobPage.locator("aside").getByText(/Alice Confidential/i)).not.toBeVisible();

    // API-Level Authorization & Multi-User Isolation Checks:
    // Bob attempts to directly fetch Alice's session details via /api/v1/sessions/:id
    const bobFetchAliceSession = await bobPage.request.get(`/api/v1/sessions/${aliceSessionId}`);
    expect(bobFetchAliceSession.status()).toBe(404);

    // Bob attempts to directly fetch messages from Alice's session via /api/v1/sessions/:id/messages
    const bobFetchAliceMessages = await bobPage.request.get(
      `/api/v1/sessions/${aliceSessionId}/messages`
    );
    expect(bobFetchAliceMessages.status()).toBe(404);

    // Bob attempts to execute a chat turn inside Alice's session
    const bobPostAliceChat = await bobPage.request.post("/api/v1/chat", {
      data: {
        sessionId: aliceSessionId,
        clientTurnId: "probe-turn-1",
        message: "Sneaky injection attempt",
      },
    });
    expect(bobPostAliceChat.status()).toBe(404);

    // Bob attempts to delete Alice's session
    const bobDeleteAliceSession = await bobPage.request.delete(
      `/api/v1/sessions/${aliceSessionId}`
    );
    expect(bobDeleteAliceSession.status()).toBe(404);

    await aliceContext.close();
    await bobContext.close();
  });
});
