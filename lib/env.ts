import { z } from "zod";

const envSchema = z.object({
  DATABASE_URL: z.string().min(1, "DATABASE_URL is required").default("postgresql://rails:rails@localhost:5432/conversation_ai"),
  NEXT_PUBLIC_SUPABASE_URL: z.string().optional().default(""),
  NEXT_PUBLIC_SUPABASE_ANON_KEY: z.string().optional().default(""),
  SUPABASE_SERVICE_ROLE_KEY: z.string().optional().default(""),
  LLM_PROVIDER: z.enum(["mock", "openai", "fallback", "ollama"]).default("mock"),
  LLM_API_KEY: z.string().optional().default(""),
  LLM_BASE_URL: z.string().optional().default(""),
  LLM_MODEL: z.string().default("gpt-4o-mini"),
  LLM_TIMEOUT_MS: z.coerce.number().default(30000),
  LLM_ENABLE_FALLBACK: z
    .string()
    .transform((val) => val === "true")
    .optional()
    .default("true"),
  LLM_FALLBACK_PROVIDERS: z.string().optional().default(""),
  EMBEDDING_PROVIDER: z.enum(["none", "mock", "openai"]).default("none"),
  EMBEDDING_API_KEY: z.string().optional().default(""),
  EMBEDDING_BASE_URL: z.string().optional().default(""),
  EMBEDDING_MODEL: z.string().default("text-embedding-3-small"),
  EMBEDDING_DIMENSIONS: z.coerce.number().default(1536),
  GMAIL_MCP_ENABLED: z
    .string()
    .transform((val) => val === "true")
    .optional()
    .default("false"),
  GOOGLE_CLIENT_ID: z.string().optional().default(""),
  GOOGLE_CLIENT_SECRET: z.string().optional().default(""),
  GOOGLE_REDIRECT_URI: z.string().optional().default("http://localhost:3000/api/v1/integrations/gmail/callback"),
  ENCRYPTION_SECRET: z.string().optional().default(""),
});

export type Env = z.infer<typeof envSchema>;

let parsedEnv: Env | null = null;

export function getEnv(): Env {
  if (!parsedEnv) {
    const result = envSchema.safeParse(process.env);
    if (!result.success) {
      console.error("❌ Environment validation error:", result.error.format());
      throw new Error(`Invalid environment configuration: ${JSON.stringify(result.error.flatten())}`);
    }
    parsedEnv = result.data;
  }
  return parsedEnv;
}
