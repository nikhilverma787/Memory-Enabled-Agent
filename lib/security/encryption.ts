import crypto from "crypto";

const ALGORITHM = "aes-256-gcm";
const IV_LENGTH = 12; // Recommended 12 bytes for AES-GCM

/**
 * Derives consistent 32-byte keys from configured and fallback secrets to allow seamless key rotation
 */
function getCandidateKeys(): Buffer[] {
  const candidateSecrets = [
    process.env.ENCRYPTION_SECRET,
    process.env.DEV_AUTH_SECRET,
    "conversation-ai-secure-encryption-key-32b-min",
  ].filter((s): s is string => Boolean(s && s.length > 0));

  const unique = Array.from(new Set(candidateSecrets));
  return unique.map((secret) => crypto.createHash("sha256").update(secret).digest());
}

function getPrimaryEncryptionKey(): Buffer {
  return getCandidateKeys()[0];
}

const getEncryptionKey = getPrimaryEncryptionKey;

export interface EncryptedData {
  encrypted: string; // Hex-encoded ciphertext
  iv: string; // Hex-encoded IV
  authTag: string; // Hex-encoded authentication tag
}

/**
 * Encrypts sensitive text using AES-256-GCM.
 * Authenticated encryption guarantees both confidentiality and integrity.
 */
export function encryptData(plaintext: string): EncryptedData {
  const key = getPrimaryEncryptionKey();
  const iv = crypto.randomBytes(IV_LENGTH);
  const cipher = crypto.createCipheriv(ALGORITHM, key, iv);

  let encrypted = cipher.update(plaintext, "utf8", "hex");
  encrypted += cipher.final("hex");
  const authTag = cipher.getAuthTag().toString("hex");

  return {
    encrypted,
    iv: iv.toString("hex"),
    authTag,
  };
}

/**
 * Decrypts AES-256-GCM encrypted data.
 * Tries the primary key first, then candidate fallback keys.
 * Throws an error if ciphertext or auth tag has been tampered with or no candidate key matches.
 */
export function decryptData(data: EncryptedData): string {
  const iv = Buffer.from(data.iv, "hex");
  const authTag = Buffer.from(data.authTag, "hex");
  const keys = getCandidateKeys();

  let lastError: unknown = null;
  for (const key of keys) {
    try {
      const decipher = crypto.createDecipheriv(ALGORITHM, key, iv);
      decipher.setAuthTag(authTag);
      let decrypted = decipher.update(data.encrypted, "hex", "utf8");
      decrypted += decipher.final("utf8");
      return decrypted;
    } catch (err) {
      lastError = err;
    }
  }

  throw (lastError || new Error("Failed to decrypt data: authentication tag mismatch"));
}

/**
 * Computes a deterministic SHA-256 hash over a canonical representation of a payload.
 * Used for email and action approval integrity verification.
 */
export function hashCanonicalPayload(payload: Record<string, unknown>): string {
  // Sort keys recursively for canonical JSON representation
  const canonicalString = JSON.stringify(sortKeysRecursively(payload));
  return crypto.createHash("sha256").update(canonicalString).digest("hex");
}

function sortKeysRecursively(obj: unknown): unknown {
  if (obj === null || typeof obj !== "object") {
    return obj;
  }
  if (Array.isArray(obj)) {
    return obj.map(sortKeysRecursively);
  }
  const sorted: Record<string, unknown> = {};
  for (const key of Object.keys(obj as Record<string, unknown>).sort()) {
    sorted[key] = sortKeysRecursively((obj as Record<string, unknown>)[key]);
  }
  return sorted;
}

/**
 * Generates an HMAC-signed state token for OAuth 2.0 CSRF protection.
 */
export function generateOAuthState(userId: string, expiresInMs = 600000): string {
  const key = getEncryptionKey();
  const expiresAt = Date.now() + expiresInMs;
  const nonce = crypto.randomBytes(16).toString("hex");
  const data = `${userId}:${expiresAt}:${nonce}`;
  const hmac = crypto.createHmac("sha256", key).update(data).digest("hex");
  const payload = Buffer.from(JSON.stringify({ data, hmac })).toString("base64url");
  return payload;
}

/**
 * Verifies and decodes an OAuth 2.0 state token.
 * Returns the userId if valid, or null if expired or invalid signature.
 */
export function verifyOAuthState(state: string): { userId: string } | null {
  try {
    const raw = Buffer.from(state, "base64url").toString("utf8");
    const { data, hmac } = JSON.parse(raw);
    const key = getEncryptionKey();
    const expectedHmac = crypto.createHmac("sha256", key).update(data).digest("hex");

    if (!crypto.timingSafeEqual(Buffer.from(hmac), Buffer.from(expectedHmac))) {
      return null;
    }

    const [userId, expiresAtStr] = data.split(":");
    const expiresAt = parseInt(expiresAtStr, 10);
    if (Date.now() > expiresAt) {
      return null; // Expired state
    }

    return { userId };
  } catch {
    return null;
  }
}
