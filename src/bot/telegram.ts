import { Bot, type Context, InlineKeyboard } from "npm:grammy";
import { env } from "../config/env.ts";
import {
  getSeenJobCount,
  getSentEmailCount,
  pruneOldSeenJobs,
} from "../db/database.ts";
import type { ScoredJob } from "../jobs/dailyRoutine.ts";
import type { DailyRoutineResult } from "../jobs/dailyRoutine.ts";
import type { CandidateProfile } from "../services/profile/ProfileExtractor.ts";
import type { ProfileExtractor } from "../services/profile/ProfileExtractor.ts";
import type { LLMProvider } from "../services/llm/LLMProvider.ts";
import type { JobApplicationMessage } from "../services/queue/SQSService.ts";
import { truncate } from "../utils/text.ts";

export interface TelegramServices {
  profileExtractor: ProfileExtractor;
  llm: LLMProvider | null;
  runDaily: () => Promise<DailyRoutineResult>;
  runSearch: (query: string, limit?: number) => Promise<ScoredJob[]>;
  getProfile?: () => Promise<CandidateProfile>;
}

interface PendingApproval {
  resolve: (approved: boolean) => void;
  timer: ReturnType<typeof setTimeout>;
}

let bot: Bot | null = null;
let botStarted = false;
let services: TelegramServices | null = null;
const pendingApprovals = new Map<string, PendingApproval>();
const conversationHistory: Array<
  { role: "user" | "assistant"; content: string }
> = [];

export function startTelegramBot(
  telegramServices: TelegramServices,
): Bot | null {
  services = telegramServices;
  const token = env.TELEGRAM_BOT_TOKEN;
  const allowedChatId = env.ALLOWED_CHAT_ID;
  if (!token || !allowedChatId) {
    console.warn(
      "Telegram disabled: TELEGRAM_BOT_TOKEN and ALLOWED_CHAT_ID are required.",
    );
    return null;
  }

  bot = new Bot(token);
  registerHandlers(bot);
  botStarted = true;
  void bot.start({
    onStart: (botInfo) =>
      console.info(
        `Telegram bot @${botInfo.username} started; restricted to chat ${allowedChatId}.`,
      ),
  }).catch((error) => {
    botStarted = false;
    console.error(`Telegram bot stopped: ${formatError(error)}`);
  });
  return bot;
}

export async function stopTelegramBot(): Promise<void> {
  for (const [token, pending] of pendingApprovals) {
    clearTimeout(pending.timer);
    pending.resolve(false);
    pendingApprovals.delete(token);
  }
  if (bot && botStarted) await bot.stop().catch(() => undefined);
  botStarted = false;
  bot = null;
}

export async function notifyTelegram(text: string): Promise<void> {
  await sendTelegramMessage(text);
}

export async function sendTelegramMessage(
  text: string,
  keyboard?: InlineKeyboard,
): Promise<void> {
  if (!bot) {
    console.info(`[telegram disabled] ${text.slice(0, 500)}`);
    return;
  }
  const chatId = telegramChatId();
  if (!chatId) return;

  const chunks = splitTelegramMessage(text);
  for (let i = 0; i < chunks.length; i++) {
    await bot.api.sendMessage(chatId, chunks[i], {
      ...(i === chunks.length - 1 && keyboard
        ? { reply_markup: keyboard }
        : {}),
    });
  }
}

export async function requestTelegramApproval(
  application: JobApplicationMessage,
): Promise<boolean> {
  if (!bot) {
    console.warn(
      `Telegram approval requested but bot is not running for application ${application.id}.`,
    );
    return false;
  }

  const chatId = telegramChatId();
  if (!chatId) return false;
  const token = crypto.randomUUID().replace(/-/g, "").slice(0, 24);
  const keyboard = new InlineKeyboard()
    .text("✅ Aprovar e enviar", `approve:${token}`)
    .text("❌ Rejeitar", `reject:${token}`);
  const details = formatApplicationForApproval(application);

  await sendTelegramMessage(details, keyboard);
  return await new Promise<boolean>((resolve) => {
    const timer = setTimeout(() => {
      pendingApprovals.delete(token);
      resolve(false);
    }, Math.max(1, env.APPROVAL_TIMEOUT_MINUTES) * 60_000);
    pendingApprovals.set(token, { resolve, timer });
  });
}

function registerHandlers(telegram: Bot): void {
  telegram.use(async (ctx, next) => {
    if (!isAllowedChat(ctx)) {
      const chatId = ctx.chat?.id;
      console.warn(
        `Ignoring Telegram message from unauthorized chat id: ${
          chatId ?? "unknown"
        }`,
      );
      return;
    }
    await next();
  });

  telegram.command("start", async (ctx) => {
    await replyLong(
      ctx,
      [
        "👋 find-job-vdanviel",
        "Agente white-label de busca e candidatura, alimentado pelo seu `data/cv.md`.",
        "",
        "Use /help para ver comandos. Você também pode conversar normalmente ou pedir vagas em linguagem natural.",
      ].join("\n"),
    );
  });

  telegram.command("help", async (ctx) => {
    await replyLong(
      ctx,
      [
        "Comandos:",
        "/profile - perfil extraído do CV",
        "/refresh - reler data/cv.md e reextrair perfil",
        "/search <termos> - buscar vagas compatíveis",
        "/jobs <termos> - alias de /search",
        "/daily - executar rotina diária agora",
        "/status - status, contagens e configuração",
        "/stats - contagens locais",
        "/prune - apagar vagas vistas há mais de 1 mês",
        "",
        "Exemplos:",
        "- vagas senior remotas de TypeScript para Brasil",
        "- senior TypeScript remote jobs in Europe",
        "- procure vagas de backend com email público",
      ].join("\n"),
    );
  });

  telegram.command("profile", async (ctx) => {
    const profile = await getProfile();
    await replyLong(ctx, formatProfile(profile));
  });

  telegram.command("refresh", async (ctx) => {
    const profile = await services?.profileExtractor.reload();
    await replyLong(
      ctx,
      profile
        ? `Perfil atualizado.\n\n${formatProfile(profile)}`
        : "ProfileExtractor não disponível.",
    );
  });

  telegram.command("status", async (ctx) => {
    const profile = await getProfile();
    const text = [
      "Status",
      `LLM_PROVIDER: ${readProvider()}`,
      `LLM disponível: ${services?.llm ? "sim" : "não"}`,
      `CV: ${env.CV_MD_PATH}`,
      `CV PDF: ${
        await fileExists(env.CV_PDF_PATH) ? "ok" : "ausente"
      } (${env.CV_PDF_PATH})`,
      `SQS_QUEUE_URL: ${env.SQS_QUEUE_URL ? "configurado" : "ausente"}`,
      `SQS_DLQ_URL: ${env.SQS_DLQ_URL ? "configurado" : "ausente"}`,
      `AWS_REGION: ${env.AWS_REGION}`,
      `SMTP: ${env.SMTP_HOST ? "configurado" : "ausente"}`,
      `MAX_EMAILS_PER_DAY: ${env.MAX_EMAILS_PER_DAY}`,
      `Cron: ${env.DAILY_CRON}`,
      `Min match score: ${env.MIN_MATCH_SCORE}`,
      `Vagas vistas: ${safeCount(getSeenJobCount)}`,
      `Emails enviados: ${safeCount(getSentEmailCount)}`,
      `Perfil: ${profile.targetPositions.join(", ") || "(vazio)"}`,
    ].join("\n");
    await replyLong(ctx, text);
  });

  telegram.command("stats", async (ctx) => {
    await replyLong(
      ctx,
      `Vagas vistas: ${safeCount(getSeenJobCount)}\nEmails enviados: ${
        safeCount(getSentEmailCount)
      }`,
    );
  });

  telegram.command("prune", async (ctx) => {
    const removed = pruneOldSeenJobs(1);
    await ctx.reply(`Vagas vistas há mais de 1 mês removidas: ${removed}`);
  });

  telegram.command("search", async (ctx) => {
    const query = typeof ctx.match === "string" ? ctx.match.trim() : "";
    await runSearchAndReply(ctx, query);
  });
  telegram.command("jobs", async (ctx) => {
    const query = typeof ctx.match === "string" ? ctx.match.trim() : "";
    await runSearchAndReply(ctx, query);
  });

  telegram.command("daily", async (ctx) => {
    await runDailyAndReply(ctx);
  });

  telegram.on("message:text", async (ctx) => {
    const text = ctx.message.text.trim();
    if (!text || text.startsWith("/")) return;
    await handleNaturalLanguage(ctx, text);
  });

  telegram.callbackQuery(/^(approve|reject):(.+)$/, async (ctx) => {
    const action = ctx.match[1];
    const token = ctx.match[2];
    const pending = pendingApprovals.get(token);
    await ctx.answerCallbackQuery(
      pending ? "Recebido." : "Aprovação expirada ou já respondida.",
    );
    if (!pending) return;
    clearTimeout(pending.timer);
    pendingApprovals.delete(token);
    pending.resolve(action === "approve");
    await ctx.editMessageReplyMarkup().catch(() => undefined);
  });
}

async function handleNaturalLanguage(
  ctx: Context,
  text: string,
): Promise<void> {
  const intent = await classifyIntent(text);
  if (intent.intent === "search_jobs") {
    await runSearchAndReply(ctx, intent.query || text);
    return;
  }
  if (intent.intent === "run_daily") {
    await runDailyAndReply(ctx);
    return;
  }
  if (intent.intent === "show_profile") {
    await replyLong(ctx, formatProfile(await getProfile()));
    return;
  }
  if (intent.intent === "status") {
    const profile = await getProfile();
    await replyLong(
      ctx,
      `Vagas vistas: ${safeCount(getSeenJobCount)}\nEmails enviados: ${
        safeCount(getSentEmailCount)
      }\nPerfil: ${profile.targetPositions.join(", ")}`,
    );
    return;
  }

  await chat(ctx, text);
}

async function runSearchAndReply(ctx: Context, query: string): Promise<void> {
  if (!services) {
    await ctx.reply("Serviços indisponíveis.");
    return;
  }
  const effectiveQuery = query.trim() || "vagas compatíveis com meu perfil";
  await ctx.reply(`🔎 Buscando vagas: ${truncate(effectiveQuery, 200)}...`);
  try {
    const jobs = await services.runSearch(effectiveQuery, 10);
    if (!jobs.length) {
      await replyLong(
        ctx,
        "Nenhuma vaga compatível encontrada agora. Você pode tentar termos mais específicos, outro idioma ou /daily.",
      );
      return;
    }
    await replyLong(ctx, formatScoredJobs(jobs));
  } catch (error) {
    await replyLong(ctx, `Falha na busca: ${formatError(error)}`);
  }
}

async function runDailyAndReply(ctx: Context): Promise<void> {
  if (!services) {
    await ctx.reply("Serviços indisponíveis.");
    return;
  }
  await ctx.reply("⏳ Rodando rotina diária...");
  try {
    const result = await services.runDaily();
    await replyLong(ctx, formatDailyResult(result));
  } catch (error) {
    await replyLong(ctx, `Falha na rotina diária: ${formatError(error)}`);
  }
}

async function chat(ctx: Context, text: string): Promise<void> {
  if (!services?.llm) {
    await replyLong(
      ctx,
      "LLM não configurado. Posso buscar vagas com /search, atualizar perfil com /refresh e ver status com /status.",
    );
    return;
  }

  try {
    const profile = await getProfile();
    conversationHistory.push({ role: "user", content: text });
    const answer = await services.llm.chatCompletion([
      {
        role: "system",
        content:
          `You are find-job-vdanviel, a white-label job-search assistant. Answer in the user's language. Be concise and honest. Do not invent jobs, application status, CV facts, or external checks. If asked for jobs, use search intent. Candidate profile: ${
            JSON.stringify(profile)
          }`,
      },
      ...conversationHistory.slice(-10),
    ], { temperature: 0.4, maxTokens: 1_500 });
    conversationHistory.push({ role: "assistant", content: answer });
    while (conversationHistory.length > 20) conversationHistory.shift();
    await replyLong(ctx, answer);
  } catch (error) {
    await replyLong(ctx, `Não consegui responder agora: ${formatError(error)}`);
  }
}

async function classifyIntent(
  text: string,
): Promise<
  {
    intent: "search_jobs" | "run_daily" | "show_profile" | "status" | "chat";
    query?: string;
  }
> {
  const lowered = text.toLowerCase();
  if (/\/daily|rotina di[áa]ria|run daily/.test(lowered)) {
    return { intent: "run_daily" };
  }
  if (
    /meu perfil|my profile|profile/.test(lowered) && !/vaga|job/.test(lowered)
  ) return { intent: "show_profile" };

  if (services?.llm) {
    try {
      const result = await services.llm.generateStructuredJSON<
        { intent?: string; query?: string }
      >(
        [
          {
            role: "system",
            content:
              `Classify the user's intent for a job-search Telegram assistant.
Return JSON: {"intent":"search_jobs"|"run_daily"|"show_profile"|"status"|"chat","query":"search keywords if search_jobs"}.
Search_jobs means find/apply/evaluate jobs, remote jobs, Brazil/abroad opportunities, specific roles, stacks or companies.`,
          },
          { role: "user", content: text },
        ],
        {
          type: "object",
          properties: { intent: { type: "string" }, query: { type: "string" } },
          required: ["intent"],
        },
        { temperature: 0 },
      );
      if (result.intent === "search_jobs") {
        return { intent: "search_jobs", query: result.query };
      }
      if (result.intent === "run_daily") return { intent: "run_daily" };
      if (result.intent === "show_profile") return { intent: "show_profile" };
      if (result.intent === "status") return { intent: "status" };
      return { intent: "chat" };
    } catch {
      // Fall back to deterministic keyword routing.
    }
  }

  if (
    /\b(vaga|vagas|job|jobs|emprego|trabalho|oportunidade|remoto|remote|hiring)\b/i
      .test(text)
  ) {
    return { intent: "search_jobs", query: text };
  }
  return { intent: "chat" };
}

function formatProfile(profile: CandidateProfile): string {
  return [
    "Perfil extraído do CV",
    `Nome: ${profile.name || "(não informado)"}`,
    `Cargos alvo: ${profile.targetPositions.join(", ") || "(não informado)"}`,
    `Seniority: ${profile.seniority || "(não informado)"}`,
    `Stack/skills: ${profile.stackSkills.join(", ") || "(não informado)"}`,
    `Idiomas: ${profile.languages.join(", ") || "(não informado)"}`,
    `Localizações preferidas: ${
      profile.preferredLocations.join(", ") || "(não informado)"
    }`,
    `Keywords: ${profile.searchKeywords.join(", ") || "(não informado)"}`,
    "",
    profile.professionalSummary || "Resumo profissional não informado.",
  ].join("\n");
}

function formatScoredJobs(jobs: ScoredJob[]): string {
  return jobs.map((item, index) => {
    const job = item.job;
    const evaluation = item.evaluation;
    return [
      `${index + 1}. ${job.title}${job.company ? ` — ${job.company}` : ""}`,
      `Compatibilidade: ${evaluation.matchScore}/100`,
      `Fonte: ${job.source}`,
      `Localização: ${
        job.location || job.country || (job.remote ? "Remote" : "não informada")
      }`,
      `Idioma: ${evaluation.coverLetterLanguage || evaluation.jobLanguage}`,
      `Link: ${job.applyUrl || job.url}`,
      job.contactEmail
        ? `Contato público: ${job.contactEmail}`
        : "Contato público: não encontrado",
      evaluation.matchReasons.length
        ? `Por quê: ${evaluation.matchReasons.slice(0, 4).join("; ")}`
        : "",
      evaluation.concerns.length
        ? `Atenção: ${evaluation.concerns.slice(0, 3).join("; ")}`
        : "",
    ].filter(Boolean).join("\n");
  }).join("\n\n");
}

function formatDailyResult(result: DailyRoutineResult): string {
  return [
    "Rotina diária concluída",
    `Vagas: ${result.scraped}`,
    `Novas: ${result.newJobs}`,
    `Avaliadas: ${result.evaluated}`,
    `Compatíveis: ${result.matched}`,
    `SQS: ${result.queued}`,
    `Sem contato: ${result.skippedNoContact}`,
    `Score baixo: ${result.skippedLowMatch}`,
    `Falhas: ${result.failed}`,
    `Antigas removidas: ${result.prunedOldJobs}`,
  ].join("\n");
}

function formatApplicationForApproval(
  application: JobApplicationMessage,
): string {
  return [
    "✉️ Aprovação para enviar candidatura",
    `Vaga: ${application.job.title}`,
    `Empresa: ${application.job.company || "não informada"}`,
    `Destinatário: ${application.contactEmail}`,
    `Assunto: ${application.subject}`,
    `Idioma da carta: ${application.coverLetterLanguage}`,
    `Link: ${application.job.applyUrl || application.job.url}`,
    `Match: ${application.matchScore ?? "n/a"}`,
    "",
    truncate(application.coverLetter, 2_500),
    "",
    "Anexo: data/cv.pdf",
  ].join("\n");
}

async function replyLong(ctx: Context, text: string): Promise<void> {
  const chunks = splitTelegramMessage(text);
  for (const chunk of chunks) await ctx.reply(chunk);
}

function splitTelegramMessage(text: string, maxLength = 3_800): string[] {
  const cleaned = text.trim() || "(vazio)";
  if (cleaned.length <= maxLength) return [cleaned];
  const chunks: string[] = [];
  let remaining = cleaned;
  while (remaining.length > maxLength) {
    let splitAt = remaining.lastIndexOf("\n\n", maxLength);
    if (splitAt < maxLength * 0.4) {
      splitAt = remaining.lastIndexOf("\n", maxLength);
    }
    if (splitAt < maxLength * 0.4) splitAt = maxLength;
    chunks.push(remaining.slice(0, splitAt).trimEnd());
    remaining = remaining.slice(splitAt).trimStart();
  }
  if (remaining) chunks.push(remaining);
  return chunks;
}

function isAllowedChat(ctx: Context): boolean {
  const allowed = env.ALLOWED_CHAT_ID;
  if (!allowed) return false;
  const chatId = ctx.chat?.id;
  return chatId !== undefined && String(chatId) === String(allowed).trim();
}

function telegramChatId(): number | string | null {
  const raw = env.ALLOWED_CHAT_ID.trim();
  if (!raw) return null;
  const numeric = Number(raw);
  return Number.isInteger(numeric) ? numeric : raw;
}

async function getProfile(): Promise<CandidateProfile> {
  if (services?.getProfile) return await services.getProfile();
  return await services?.profileExtractor.getProfile() ?? {
    targetPositions: [],
    seniority: "",
    stackSkills: [],
    languages: [],
    preferredLocations: [],
    professionalSummary: "",
    searchKeywords: [],
  };
}

async function fileExists(path: string): Promise<boolean> {
  try {
    return (await Deno.stat(path)).isFile;
  } catch {
    return false;
  }
}

function safeCount(fn: () => number): number {
  try {
    return fn();
  } catch {
    return 0;
  }
}

function readProvider(): string {
  try {
    return env.LLM_PROVIDER;
  } catch (error) {
    return `invalid (${formatError(error)})`;
  }
}

function formatError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
