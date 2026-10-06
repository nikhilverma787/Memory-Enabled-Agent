export type LogLevel = "debug" | "info" | "warn" | "error";

export interface LogContext {
  requestId?: string;
  userId?: string;
  sessionId?: string;
  component?: string;
  action?: string;
  durationMs?: number;
  [key: string]: unknown;
}

const REDACT_KEYS = new Set([
  "password",
  "token",
  "apikey",
  "api_key",
  "secret",
  "authorization",
  "sessiontoken",
  "accesstoken",
  "refreshtoken",
]);

function sanitizeValue(key: string, value: unknown): unknown {
  if (typeof key === "string" && REDACT_KEYS.has(key.toLowerCase())) {
    return "[REDACTED]";
  }
  if (value && typeof value === "object" && !Array.isArray(value)) {
    const sanitized: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      sanitized[k] = sanitizeValue(k, v);
    }
    return sanitized;
  }
  return value;
}

export class StructuredLogger {
  private component: string;

  constructor(component = "app") {
    this.component = component;
  }

  private log(level: LogLevel, message: string, context: LogContext = {}) {
    const timestamp = new Date().toISOString();
    const entry = {
      timestamp,
      level: level.toUpperCase(),
      component: context.component || this.component,
      message,
      ...(sanitizeValue("context", context) as Record<string, unknown>),
    };

    if (process.env.NODE_ENV === "test" && !process.env.DEBUG_TESTS) {
      // Keep test output clean unless DEBUG_TESTS is set
      return;
    }

    const json = JSON.stringify(entry);
    if (level === "error") {
      console.error(json);
    } else if (level === "warn") {
      console.warn(json);
    } else {
      console.log(json);
    }
  }

  debug(message: string, context?: LogContext) {
    if (process.env.DEBUG || process.env.NODE_ENV === "development") {
      this.log("debug", message, context);
    }
  }

  info(message: string, context?: LogContext) {
    this.log("info", message, context);
  }

  warn(message: string, context?: LogContext) {
    this.log("warn", message, context);
  }

  error(message: string, error?: unknown, context: LogContext = {}) {
    let errorDetails: Record<string, unknown> = {};
    if (error instanceof Error) {
      errorDetails = { errorName: error.name, errorMessage: error.message, stack: error.stack };
    } else if (error && typeof error === "object" && !Array.isArray(error)) {
      errorDetails = error as Record<string, unknown>;
    } else if (error !== undefined) {
      errorDetails = { errorMessage: String(error) };
    }
    this.log("error", message, { ...errorDetails, ...context });
  }
}

export const logger = new StructuredLogger("core");
