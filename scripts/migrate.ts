import fs from "fs";
import path from "path";
import dotenv from "dotenv";

dotenv.config({ path: ".env.local" });
dotenv.config();

import { query, closeDbPool } from "../lib/db/client";

async function runMigrations() {
  console.log("🚀 Starting database migrations...");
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
