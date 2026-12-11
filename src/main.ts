import { env, loadDotEnv } from "./config/env.ts";
import {
  closeDatabase,
  initDatabase,
  pruneOldSeenJobs,
} from "./db/database.ts";
import { LLMFactory } from "./services/llm/LLMFactory.ts";
import type { LLMProvider } from "./services/llm/LLMProvider.ts";
import {
  ensureCvMarkdownFromPdfOnStartup,
  rebuildCvMarkdownFromPdf,
} from "./services/profile/CvPdfToMarkdown.ts";
import {
  ProfileExtractor,
  startCvWatcher,
} from "./services/profile/ProfileExtractor.ts";
import { searchCompatibleJobs } from "./jobs/dailyRoutine.ts";
import { runDailyRoutine } from "./jobs/dailyRoutine.ts";
import type { DailyRoutineResult } from "./jobs/dailyRoutine.ts";
import {
  notifyTelegram,
  startTelegramBot,
  stopTelegramBot,
} from "./bot/telegram.ts";
import { SQSService } from "./services/queue/SQSService.ts";
import { ScraperManager } from "./scrapers/ScraperManager.ts";
import { startSQSConsumer } from "./workers/sqsConsumer.ts";

let scrapingRunning = false;

export async function main(): Promise<void> {
  await loadDotEnv(".env");

  // Runtime contract. AWS credentials are intentionally not checked here;
  // AWS SDK v3 resolves env/shared config/SSO/process/web identity/IMDSv2/etc.
  requireRuntimeEnv("SQS_QUEUE_URL");
  requireRuntimeEnv("SQS_DLQ_URL");
  requireRuntimeEnv("TELEGRAM_BOT_TOKEN");
  requireRuntimeEnv("SMTP_HOST");
  if (env.SMTP_AUTH) {
    requireRuntimeEnv("SMTP_USER");
    requireRuntimeEnv("SMTP_PASS");
  }
  if (!env.SMTP_FROM) {
    throw new Error(
      "Missing required environment variable: SMTP_FROM or SMTP_USER",
    );
  }

  await Deno.mkdir(dbDirectory(env.DB_PATH), { recursive: true });
  const dataDir = dirname(env.CV_MD_PATH);
  await Deno.mkdir(dataDir, { recursive: true });
  await initDatabase(env.DB_PATH);
  const prunedAtStartup = pruneOldSeenJobs(1);
  if (prunedAtStartup) {
    console.info(`Pruned ${prunedAtStartup} viewed jobs older than one month.`);
  }

  let llm: LLMProvider | null = null;
  let llmConfigurationError: string | null = null;
  try {
    llm = LLMFactory.create();
    console.info(`LLM provider configured: ${env.LLM_PROVIDER}`);
  } catch (error) {
    // Keep the process observable and useful, but daily application generation
    // requires a working LLM. No fake personalized letters are sent.
    llmConfigurationError = formatError(error);
    console.error(`LLM provider not configured: ${llmConfigurationError}`);
  }

  const profileExtractor = new ProfileExtractor(
    llm,
    env.CV_MD_PATH,
    async (profile) => {
      await notifyTelegram(
        `📄 CV atualizado. Perfil reextraído.\nCargos: ${
          profile.targetPositions.join(", ") || "(não informado)"
        }\nSkills: ${
          profile.stackSkills.slice(0, 10).join(", ") || "(não informado)"
        }`,
      ).catch(() => undefined);
    },
  );

  const cvPdfConversion = await ensureCvMarkdownFromPdfOnStartup({
    pdfPath: env.CV_PDF_PATH,
    mdPath: env.CV_MD_PATH,
  });

  if (cvPdfConversion.status === "converted") {
    console.info(
      `CV PDF converted to Markdown at ${env.CV_MD_PATH}; review generated content for accuracy.`,
    );
  } else if (cvPdfConversion.status === "md_not_empty") {
    console.info("CV Markdown already has content; PDF conversion skipped.");
  } else if (cvPdfConversion.status === "pdf_not_file") {
    console.warn(
      `CV PDF conversion skipped: not a file at ${env.CV_PDF_PATH}.`,
    );
  } else if (cvPdfConversion.status === "no_text") {
    console.warn(
      `CV PDF conversion found no extractable text in ${env.CV_PDF_PATH}; ` +
        "existing Markdown was left unchanged. Scanned PDFs need OCR or manual Markdown.",
    );
  } else if (cvPdfConversion.status === "failed") {
    console.warn(
      `CV PDF conversion failed; continuing with existing Markdown: ${
        cvPdfConversion.error ?? "unknown error"
      }`,
    );
  }

  await profileExtractor.reload();
  console.info(`CV profile loaded from ${env.CV_MD_PATH}.`);
  console.info(
    `CV PDF attachments expected at ${env.CV_PDF_PATH_PTBR} (pt) and ${env.CV_PDF_PATH_EN} (en); legacy fallback ${env.CV_PDF_PATH}.`,
  );

  const scraperManager = new ScraperManager();
  const sqs = new SQSService();

  // One scraping run at a time, shared by the cron daily routine and the
  // Telegram-triggered searches (/daily, /positions). The bot
  // reads `scrapingRunning` via `isScrapingBusy` to answer a standard
  // "busy" message instead of starting another run.
  const withScrapingLock = async <T>(
    alreadyRunningMessage: string,
    run: () => Promise<T>,
  ): Promise<T> => {
    if (scrapingRunning) throw new Error(alreadyRunningMessage);
    scrapingRunning = true;
    try {
      return await run();
    } finally {
      scrapingRunning = false;
    }
  };

  const runDailySafe = (query?: string): Promise<DailyRoutineResult> =>
    withScrapingLock(
      "Daily routine is already running.",
      () =>
        runDailyRoutine({
          profileExtractor,
          llm,
          scraperManager,
          sqs,
          query,
        }),
    );

  startTelegramBot({
    profileExtractor,
    llm,
    runDaily: () => runDailySafe(),
    runSearch: (query, limit = 10, options) =>
      withScrapingLock("Scraping is already running.", async () => {
        const profile = await profileExtractor.getProfile();
        return await searchCompatibleJobs(
          profile,
          llm,
          query,
          limit,
          scraperManager,
          options,
        );
      }),
    isScrapingBusy: () => scrapingRunning,
    getProfile: () => profileExtractor.getProfile(),
    rebuildCvFromPdf: async () => {
      profileExtractor.suppressWatcherReloads(5000);
      return await rebuildCvMarkdownFromPdf({
        pdfPath: env.CV_PDF_PATH,
        mdPath: env.CV_MD_PATH,
      });
    },
    purgeQueue: () => sqs.purgeQueue(),
  });

  if (llmConfigurationError) {
    await notifyTelegram(`⚠️ LLM não configurado: ${llmConfigurationError}`)
      .catch(() => undefined);
  }

  const cvWatcher = startCvWatcher(profileExtractor, env.CV_MD_PATH);
  console.info(
    `Telegram approval ${
      env.REQUIRE_TELEGRAM_APPROVAL
        ? "required"
        : "DISABLED (emails send automatically)"
    } (timeout ${env.APPROVAL_TIMEOUT_MINUTES} min, min match score ${env.MIN_MATCH_SCORE}).`,
  );
  const stopConsumer = await startSQSConsumer(sqs);

  // Daily scheduled routine. Deno.cron requires `--unstable-cron` on Deno 2.x
  // versions where it has not been stabilized; deno.json tasks include it.
  Deno.cron("daily-job-search-and-applications", env.DAILY_CRON, async () => {
    if (scrapingRunning) {
      console.warn(
        "Skipping scheduled daily routine because a run is already in progress.",
      );
      return;
    }
    try {
      await runDailySafe();
    } catch (error) {
      console.error(`Scheduled daily routine failed: ${formatError(error)}`);
      await notifyTelegram(
        `❌ Rotina diária agendada falhou: ${formatError(error)}`,
      ).catch(() => undefined);
    }
  });

  // Housekeeping routine: viewed-job history older than one month is removed.
  // The daily routine also runs this cleanup; this separate cron keeps it
  // hourly-safe and visible in scheduled deployments. We run it at 03:17 daily.
  Deno.cron("prune-viewed-jobs-older-than-one-month", "17 3 * * *", () => {
    try {
      const removed = pruneOldSeenJobs(1);
      console.info(`Pruned ${removed} viewed jobs older than one month.`);
    } catch (error) {
      console.warn(`Viewed-job pruning failed: ${formatError(error)}`);
    }
  });

  const shutdown = async (signal: string) => {
    console.info(`Received ${signal}; shutting down.`);
    try {
      cvWatcher.close();
    } catch { /* noop */ }
    stopConsumer();
    await stopTelegramBot().catch(() => undefined);
    await sqs.close().catch(() => undefined);
    closeDatabase();
  };
  Deno.addSignalListener("SIGINT", () => void shutdown("SIGINT"));
  Deno.addSignalListener("SIGTERM", () => void shutdown("SIGTERM"));

  await notifyTelegram(
    `🚀 find-job-vdanviel iniciado.\nCV: ${env.CV_MD_PATH}\nCron: ${env.DAILY_CRON}\nLLM: ${env.LLM_PROVIDER}`,
  ).catch(() => undefined);
  console.info("find-job-vdanviel ready.");
}

function requireRuntimeEnv(name: string): void {
  if (!Deno.env.get(name)) {
    throw new Error(`Missing required environment variable: ${name}`);
  }
}

function dbDirectory(dbPath: string): string {
  if (dbPath === ":memory:") return ".";
  return dirname(dbPath);
}

function dirname(path: string): string {
  const normalized = path.replace(/\/+$/, "");
  const index = normalized.lastIndexOf("/");
  if (index === -1) return ".";
  if (index === 0) return "/";
  return normalized.slice(0, index);
}

function formatError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

if (import.meta.main) {
  try {
    await main();
  } catch (error) {
    console.error(formatError(error));
    closeDatabase();
    Deno.exit(1);
  }
}
