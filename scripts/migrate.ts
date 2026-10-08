import fs from "fs";
import path from "path";
import dotenv from "dotenv";

dotenv.config({ path: ".env.local" });
dotenv.config();

// CLI migration script does not issue web sessions; allow running with only DATABASE_URL configured
if (!process.env.AUTH_SECRET && !process.env.DEV_AUTH_SECRET) {
  process.env.AUTH_SECRET = "cli-migrate-ephemeral-auth-secret-32b";
}

import { query, closeDbPool } from "../lib/db/client";

async function waitForDatabase(maxAttempts = 10, delayMs = 2000) {
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      await query("SELECT 1");
      return;
    } catch (err) {
      if (attempt === maxAttempts) throw err;
      console.log(`Waiting for PostgreSQL (${attempt}/${maxAttempts})...`);
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
}

async function runMigrations() {
  console.log("🚀 Starting database migrations...");
  await waitForDatabase();
  const migrationsDir = path.join(__dirname, "../supabase/migrations");
  const files = fs.readdirSync(migrationsDir).filter((f) => f.endsWith(".sql")).sort();

  for (const file of files) {
    const filePath = path.join(migrationsDir, file);
    console.log(`Applying migration: ${file}`);
    const sql = fs.readFileSync(filePath, "utf-8");
    await query(sql);
    console.log(`✅ Applied migration: ${file}`);
  }

  console.log("🎉 All migrations applied successfully!");
  await closeDbPool();
}

runMigrations().catch((err) => {
  console.error("❌ Migration failed:", err);
  process.exit(1);
});
