export type LLMProviderName =
  | "openrouter"
  | "groq"
  | "ollama"
  | "amazon-bedrock";

function read(name: string): string | undefined {
  const value = Deno.env.get(name);
  if (value === undefined || value === "") return undefined;
  return value;
}

export function getEnv(name: string, fallback?: string): string {
  const value = read(name);
  if (value !== undefined) return value;
  if (fallback !== undefined) return fallback;
  return "";
}

export function requireEnv(name: string): string {
  const value = read(name);
  if (!value) throw new Error(`Missing required environment variable: ${name}`);
  return value;
}

export function getBoolean(name: string, fallback = false): boolean {
  return getOptionalBoolean(name) ?? fallback;
}

export function getOptionalBoolean(name: string): boolean | undefined {
  const value = read(name);
  if (value === undefined) return undefined;
  return ["1", "true", "yes", "y", "on"].includes(value.toLowerCase());
}

export function getInteger(name: string, fallback: number): number {
  const value = read(name);
  if (value === undefined) return fallback;
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) ? parsed : fallback;
}

export function getList(name: string): string[] {
  const value = read(name);
  if (!value) return [];
  return value
    .split(/[\n,;]/)
    .map((item) => item.trim())
    .filter(Boolean);
}

export async function loadDotEnv(path = ".env"): Promise<void> {
  try {
    const text = await Deno.readTextFile(path);
    for (const rawLine of text.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith("#")) continue;
      const normalized = line.startsWith("export ")
        ? line.slice(7).trim()
        : line;
      const eq = normalized.indexOf("=");
      if (eq === -1) continue;
      const key = normalized.slice(0, eq).trim();
      let value = normalized.slice(eq + 1).trim();
      if (!key || Deno.env.get(key) !== undefined) continue;
      if (
        (value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'"))
      ) {
        value = value.slice(1, -1);
      }
      value = value.replace(/\\n/g, "\n");
      Deno.env.set(key, value);
    }
  } catch (error) {
    if (error instanceof Deno.errors.NotFound) return;
    throw error;
  }
}

export const env = {
  get APP_NAME() {
    return getEnv("APP_NAME", "find-job-vdanviel");
  },

  // AWS SDK v3 uses its Default Credential Provider Chain. Do not read or pass
  // AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY or AWS_SESSION_TOKEN here.
  get AWS_REGION() {
    return getEnv("AWS_REGION", "us-east-1");
  },
  get AWS_PROFILE() {
    return getEnv("AWS_PROFILE");
  },
  get SQS_QUEUE_URL() {
    return getEnv("SQS_QUEUE_URL");
  },
  get SQS_DLQ_URL() {
    return getEnv("SQS_DLQ_URL");
  },
  get SQS_VISIBILITY_TIMEOUT() {
    return getInteger("SQS_VISIBILITY_TIMEOUT", 600);
  },
  get SQS_WAIT_TIME_SECONDS() {
    return getInteger("SQS_WAIT_TIME_SECONDS", 20);
  },
  get SQS_MAX_MESSAGES() {
    return getInteger("SQS_MAX_MESSAGES", 1);
  },
  get SQS_MAX_RECEIVE_COUNT() {
    return getInteger("SQS_MAX_RECEIVE_COUNT", 3);
  },

  get TELEGRAM_BOT_TOKEN() {
    return getEnv("TELEGRAM_BOT_TOKEN");
  },
  get REQUIRE_TELEGRAM_APPROVAL() {
    return getBoolean("REQUIRE_TELEGRAM_APPROVAL", false);
  },
  get APPROVAL_TIMEOUT_MINUTES() {
    return getInteger("APPROVAL_TIMEOUT_MINUTES", 60);
  },

  get SMTP_USER() {
    return getEnv("SMTP_USER");
  },
  get SMTP_PASS() {
    return getEnv("SMTP_PASS");
  },
  get SMTP_HOST() {
    return getEnv("SMTP_HOST");
  },
  get SMTP_PORT() {
    return getInteger("SMTP_PORT", 465);
  },
  get SMTP_SECURE(): boolean | undefined {
    return getOptionalBoolean("SMTP_SECURE");
  },
  get SMTP_REQUIRE_TLS(): boolean | undefined {
    return getOptionalBoolean("SMTP_REQUIRE_TLS");
  },
  get SMTP_AUTH() {
    return getBoolean("SMTP_AUTH", true);
  },
  get SMTP_FROM() {
    return getEnv("SMTP_FROM", env.SMTP_USER);
  },
  get SMTP_FROM_NAME() {
    return getEnv("SMTP_FROM_NAME", env.APP_NAME);
  },
  get MAX_EMAILS_PER_DAY() {
    return getInteger("MAX_EMAILS_PER_DAY", 40);
  },
  get MIN_SEND_DELAY_MS() {
    return getInteger("MIN_SEND_DELAY_MS", 30_000);
  },
  get MAX_SEND_DELAY_MS() {
    return getInteger("MAX_SEND_DELAY_MS", 120_000);
  },

  get LLM_PROVIDER(): LLMProviderName {
    const provider = getEnv("LLM_PROVIDER", "openrouter").toLowerCase();
    if (provider === "bedrock") return "amazon-bedrock";
    if (provider === "amazon-bedrock") return provider;
    if (
      provider === "openrouter" || provider === "groq" || provider === "ollama"
    ) {
      return provider;
    }
    throw new Error(
      `Unsupported LLM_PROVIDER: ${provider}. Use openrouter, groq, ollama or amazon-bedrock.`,
    );
  },
  get OPENROUTER_API_KEY() {
    return getEnv("OPENROUTER_API_KEY");
  },
  get OPENROUTER_MODEL() {
    return getEnv("OPENROUTER_MODEL", "openai/gpt-4o-mini");
  },
  get GROQ_API_KEY() {
    return getEnv("GROQ_API_KEY");
  },
  get GROQ_MODEL() {
    return getEnv("GROQ_MODEL", "llama-3.3-70b-versatile");
  },
  get OLLAMA_BASE_URL() {
    return getEnv("OLLAMA_BASE_URL", "http://localhost:11434").replace(
      /\/+$/,
      "",
    );
  },
  get OLLAMA_MODEL() {
    return getEnv("OLLAMA_MODEL", "llama3.1");
  },
  get BEDROCK_MODEL_ID() {
    return getEnv(
      "BEDROCK_MODEL_ID",
      "anthropic.claude-3-5-sonnet-20241022-v2:0",
    );
  },

  get DAILY_CRON() {
    return getEnv("DAILY_CRON", "0 9 * * *");
  },
  get MIN_MATCH_SCORE() {
    return getInteger("MIN_MATCH_SCORE", 20);
  },
  get MAX_JOBS_PER_RUN() {
    return getInteger("MAX_JOBS_PER_RUN", 50);
  },
  get MAX_AGE_DAYS() {
    return getInteger("MAX_AGE_DAYS", 30);
  },

  get DB_PATH() {
    return getEnv("DB_PATH", "./db/find-job-vdanviel.db");
  },
  get CV_MD_PATH() {
    return getEnv("CV_MD_PATH", "./data/cv.md");
  },
  // Legacy single PDF: source for the startup/`/refresh` PDF→Markdown
  // conversion and last-resort attachment fallback. Application emails
  // prefer the per-language variants below (selected by job language).
  get CV_PDF_PATH() {
    return getEnv("CV_PDF_PATH", "./data/cv.pdf");
  },
  get CV_PDF_PATH_PTBR() {
    return getEnv("CV_PDF_PATH_PTBR", "./data/cv/CV_PTBR.pdf");
  },
  get CV_PDF_PATH_EN() {
    return getEnv("CV_PDF_PATH_EN", "./data/cv/CV_EN.pdf");
  },
};

export function assertRuntimeConfig(): void {
  requireEnv("SQS_QUEUE_URL");
  // SQS_DLQ_URL is required by this project's deployment contract. SQS redrive
  // can also target it, and permanent poison messages can be moved explicitly.
  requireEnv("SQS_DLQ_URL");
  requireEnv("TELEGRAM_BOT_TOKEN");
  requireEnv("SMTP_HOST");
  if (env.SMTP_AUTH) {
    requireEnv("SMTP_USER");
    requireEnv("SMTP_PASS");
  }
  if (!env.SMTP_FROM) requireEnv("SMTP_FROM");
}
