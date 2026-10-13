/**
 * Generates local `.env` secrets (AUTH_SECRET, ENCRYPTION_SECRET) if missing
 * so Docker Compose and local startup never rely on checked-in literal secrets.
 */
import fs from "fs";
import path from "path";
import crypto from "crypto";

const envPath = path.resolve(process.cwd(), ".env");
const examplePath = path.resolve(process.cwd(), ".env.example");

if (!fs.existsSync(envPath) && fs.existsSync(examplePath)) {
  fs.copyFileSync(examplePath, envPath);
  console.log("Created .env from .env.example");
}

const content = fs.existsSync(envPath) ? fs.readFileSync(envPath, "utf8") : "";
const lines = content.split(/\r?\n/);

function upsertSecret(key: string): boolean {
  const idx = lines.findIndex((l) => l.startsWith(`${key}=`));
  if (idx >= 0) {
    const val = lines[idx].slice(key.length + 1).trim();
    if (val.length >= 32) return false;
    lines[idx] = `${key}=${crypto.randomBytes(32).toString("hex")}`;
    return true;
  }
  lines.push(`${key}=${crypto.randomBytes(32).toString("hex")}`);
  return true;
}

const updatedAuth = upsertSecret("AUTH_SECRET");
const updatedEnc = upsertSecret("ENCRYPTION_SECRET");

if (updatedAuth || updatedEnc) {
  fs.writeFileSync(envPath, lines.filter((l, i, arr) => i < arr.length - 1 || l !== "").join("\n") + "\n");
  console.log(
    `Initialized local secrets in .env (${[updatedAuth ? "AUTH_SECRET" : "", updatedEnc ? "ENCRYPTION_SECRET" : ""].filter(Boolean).join(", ")}).`
  );
} else {
  console.log(".env already contains valid AUTH_SECRET and ENCRYPTION_SECRET.");
}
