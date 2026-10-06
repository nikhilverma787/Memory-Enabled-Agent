import { z } from "zod";

const booleanString = (defaultVal: "true" | "false" = "false") =>
  z
    .string()
    .transform((val) => val === "true")
    .optional()
    .default(defaultVal);

const envSchema = z
  .object({
    DATABASE_URL: z
      .string()
      .min(1, "DATABASE_URL is required")
      .default("postgresql://postgres:postgres@localhost:5432/conversation_ai"),
    AUTH_SECRET: z.string().optional().default(""),
    DEV_AUTH_SECRET: z.string().optional().default(""),
    ALLOW_DEV_AUTH: booleanString("false"),
    NEXT_PUBLIC_SUPABASE_URL: z.string().optional().default(""),
    NEXT_PUBLIC_SUPABASE_ANON_KEY: z.string().optional().default(""),
    SUPABASE_SERVICE_ROLE_KEY: z.string().optional().default(""),

    LLM_PROVIDER: z.enum(["mock", "openai", "fallback", "ollama"]).default("mock"),
    LLM_API_KEY: z.string().optional().default(""),
    LLM_BASE_URL: z.string().optional().default(""),
    LLM_MODEL: z.string().default("gpt-4o-mini"),
    LLM_TIMEOUT_MS: z.coerce.number().default(30000),
    LLM_ENABLE_FALLBACK: booleanString("true"),
    LLM_FALLBACK_PROVIDERS: z.string().optional().default(""),
    LLM_FALLBACK_API_KEY: z.string().optional().default(""),
    LLM_FALLBACK_BASE_URL: z.string().optional().default(""),
    LLM_FALLBACK_MODEL: z.string().optional().default(""),
    ALLOW_MOCK_LLM: booleanString("false"),
    AGENT_TIMEOUT_MS: z.coerce.number().default(60000),

    EMBEDDING_PROVIDER: z.enum(["none", "mock", "openai"]).default("none"),
    EMBEDDING_API_KEY: z.string().optional().default(""),
    EMBEDDING_BASE_URL: z.string().optional().default(""),
    EMBEDDING_MODEL: z.string().default("text-embedding-3-small"),
    EMBEDDING_DIMENSIONS: z.coerce.number().int().positive().default(1536),
    CROSS_SESSION_SIMILARITY_THRESHOLD: z.coerce.number().min(0).max(2).default(0.5),

    GMAIL_MCP_ENABLED: booleanString("false"),
    GOOGLE_CLIENT_ID: z.string().optional().default(""),
    GOOGLE_CLIENT_SECRET: z.string().optional().default(""),
    GOOGLE_REDIRECT_URI: z
      .string()
      .optional()
      .default("http://localhost:3000/api/v1/integrations/gmail/callback"),
    ENCRYPTION_SECRET: z.string().optional().default(""),

    CORS_ALLOWED_ORIGINS: z.string().optional().default(""),
    NEXT_PUBLIC_API_URL: z.string().optional().default("http://localhost:3000"),
    NEXT_PUBLIC_APP_URL: z.string().optional().default("http://localhost:3001"),

    SYNC_MEMORY_EXTRACTION: booleanString("false"),
    DEBUG_SQL: z.string().optional().default(""),
  })
  .superRefine((data, ctx) => {
    const hasSupabase = Boolean(
      data.NEXT_PUBLIC_SUPABASE_URL && data.NEXT_PUBLIC_SUPABASE_ANON_KEY
    );
    const sessionSecret = data.AUTH_SECRET || data.DEV_AUTH_SECRET;
    if (!hasSupabase && sessionSecret.length < 32) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["AUTH_SECRET"],
        message:
          "AUTH_SECRET (or DEV_AUTH_SECRET) must be at least 32 characters when Supabase Auth is not configured.",
      });
    }
    if (data.GMAIL_MCP_ENABLED && (data.ENCRYPTION_SECRET || "").length < 32) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["ENCRYPTION_SECRET"],
        message: "ENCRYPTION_SECRET must be at least 32 characters when GMAIL_MCP_ENABLED=true.",
      });
    }
  });

export type Env = z.infer<typeof envSchema>;

let parsedEnv: Env | null = null;

export function getEnv(): Env {
  if (!parsedEnv) {
    const result = envSchema.safeParse(process.env);
    if (!result.success) {
      console.error("❌ Environment validation error:", result.error.format());
      throw new Error(
        `Invalid environment configuration: ${JSON.stringify(result.error.flatten())}`
      );
    }
    parsedEnv = result.data;
  }
  return parsedEnv;
}

export function resetEnvCacheForTest(): void {
  parsedEnv = null;
}
