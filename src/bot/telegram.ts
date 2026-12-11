import {
  Bot,
  type Context,
  GrammyError,
  HttpError,
  InlineKeyboard,
} from "npm:grammy";
import { env } from "../config/env.ts";
import {
  type AllTableCounts,
  getAllTableCounts,
  getSeenJobCount,
  getSentEmailCount,
  listKnownTelegramChatIds,
  pruneOldSeenJobs,
  recordTelegramChat,
  truncateAllTables,
} from "../db/database.ts";
import type {
  ScoredJob,
  SearchCompatibleJobsOptions,
} from "../jobs/dailyRoutine.ts";
import type { DailyRoutineResult } from "../jobs/dailyRoutine.ts";
import type { CvPdfToMarkdownResult } from "../services/profile/CvPdfToMarkdown.ts";
import type { CandidateProfile } from "../services/profile/ProfileExtractor.ts";
import type { ProfileExtractor } from "../services/profile/ProfileExtractor.ts";
import type { LLMProvider } from "../services/llm/LLMProvider.ts";
import {
  cvPdfPathForVariant,
  cvVariantForApplication,
} from "../services/mailer/SMTPMailer.ts";
import type { JobApplicationMessage } from "../services/queue/SQSService.ts";
import { stripHtml, truncate } from "../utils/text.ts";

export interface TelegramServices {
  profileExtractor: ProfileExtractor;
  llm: LLMProvider | null;
  runDaily: () => Promise<DailyRoutineResult>;
  runSearch: (
    query: string,
    limit?: number,
    options?: SearchCompatibleJobsOptions,
  ) => Promise<ScoredJob[]>;
  getProfile?: () => Promise<CandidateProfile>;
  rebuildCvFromPdf?: () => Promise<CvPdfToMarkdownResult>;
  purgeQueue?: () => Promise<void>;
  isScrapingBusy?: () => boolean;
}

interface PendingApproval {
  application: JobApplicationMessage;
  resolve: (approvedApplication: JobApplicationMessage | null) => void;
  timer: ReturnType<typeof setTimeout>;
}

export const POSITIONS_PAGE_SIZE = 5;
export const POSITIONS_LIMIT = 50;
export const SCRAPING_BUSY_MESSAGE =
  "⏳ Ainda estou processando o pedido anterior (scraping em andamento). Aguarde a conclusão — assim que terminar, volto a responder por aqui.";

/**
 * Whether an incoming update must be answered with the busy message instead
 * of being processed. Only text messages are blocked: approval
 * callbacks are not text, and a text that replaces a pending approval
 * e-mail (`hasPendingEdit`) must keep working while a run is in progress.
 */
export function shouldBlockWhileScraping(input: {
  busy: boolean;
  hasPendingEdit: boolean;
  isTextMessage: boolean;
}): boolean {
  return input.busy && input.isTextMessage && !input.hasPendingEdit;
}
const POSITIONS_TTL_MS = 30 * 60_000;
const POSITIONS_DESCRIPTION_LENGTH = 500;

export interface PositionArea {
  slug: string;
  label: string;
  query: string;
}

export const POSITIONS_AREAS: PositionArea[] = [
  { slug: "tecnologia", label: "💻 Tecnologia", query: "vagas de tecnologia" },
  {
    slug: "administrativo",
    label: "🗂️ Administrativo",
    query: "vagas administrativas administrativo",
  },
  {
    slug: "financeiro",
    label: "💰 Financeiro",
    query: "vagas financeiras financeiro",
  },
  { slug: "marketing", label: "📣 Marketing", query: "vagas de marketing" },
  { slug: "vendas", label: "🛒 Vendas", query: "vagas de vendas" },
  {
    slug: "rh",
    label: "🧑‍💼 RH",
    query: "vagas de recursos humanos recrutamento",
  },
  {
    slug: "operacional",
    label: "🚚 Operacional",
    query: "vagas operacionais operacional logística",
  },
  { slug: "saude", label: "🩺 Saúde", query: "vagas de saúde" },
];

export function findPositionArea(slug: string): PositionArea | undefined {
  return POSITIONS_AREAS.find((area) => area.slug === slug);
}

interface PendingPositions {
  jobs: ScoredJob[];
  offset: number;
  label: string;
  timer: ReturnType<typeof setTimeout>;
}

let bot: Bot | null = null;
let botId: number | null = null;
let botStarted = false;
let announcedNoKnownChats = false;
let services: TelegramServices | null = null;
const pendingApprovals = new Map<string, PendingApproval>();
const pendingEdits = new Map<string, string>();
const pendingDeletions = new Map<string, ReturnType<typeof setTimeout>>();
const pendingPositions = new Map<string, PendingPositions>();
const conversationHistory: Array<
  { role: "user" | "assistant"; content: string }
> = [];

export function startTelegramBot(
  telegramServices: TelegramServices,
): Bot | null {
  services = telegramServices;
  const token = env.TELEGRAM_BOT_TOKEN;
  if (!token) {
    console.warn("Telegram disabled: TELEGRAM_BOT_TOKEN is required.");
    return null;
  }

  bot = new Bot(token);
  registerHandlers(bot);
  // Outermost error boundary. Without this, grammY's default handler stops
  // polling on the first middleware error (e.g. a transient ECONNRESET on
  // sendMessage during /positions paging). Log and continue for transient
  // or per-chat failures; only fatal config errors (401/409) stop the bot.
  // Never reply from here: with HttpError the network is down, and a
  // second throw would stop the bot exactly like the default handler.
  bot.catch((err) => {
    const error = err.error;
    if (isFatalTelegramError(error)) {
      console.error(
        `[telegram] fatal error handling update ${err.ctx.update.update_id}: ${
          describeTelegramError(error)
        }`,
      );
      throw error;
    }
    console.warn(
      `[telegram] error handling update ${err.ctx.update.update_id}: ${
        describeTelegramError(error)
      }`,
    );
  });
  botStarted = true;
  void bot.start({
    onStart: (botInfo) => {
      botId = botInfo.id;
      console.info(
        `Telegram bot @${botInfo.username} started; ${knownTelegramChatRecipients().length} known chat(s) for notifications; incoming chats not restricted.`,
      );
    },
  }).catch((error) => {
    botStarted = false;
    console.error(`Telegram bot stopped: ${formatError(error)}`);
  });
  return bot;
}

export async function stopTelegramBot(): Promise<void> {
  for (const token of [...pendingApprovals.keys()]) {
    settlePendingApproval(token, null);
  }
  for (const timer of pendingDeletions.values()) clearTimeout(timer);
  pendingDeletions.clear();
  for (const pending of pendingPositions.values()) clearTimeout(pending.timer);
  pendingPositions.clear();
  pendingEdits.clear();
  if (bot && botStarted) await bot.stop().catch(() => undefined);
  botStarted = false;
  bot = null;
  botId = null;
}

export async function notifyTelegram(text: string): Promise<number> {
  return await notifyTelegramToAllKnownChats(text);
}

export async function sendTelegramMessage(
  text: string,
  keyboard?: InlineKeyboard,
): Promise<number> {
  return await notifyTelegramToAllKnownChats(text, keyboard);
}

export async function notifyTelegramToAllKnownChats(
  text: string,
  keyboard?: InlineKeyboard,
): Promise<number> {
  const telegram = bot;
  if (!telegram) {
    console.info(`[telegram disabled] ${text.slice(0, 500)}`);
    return 0;
  }

  const recipients = knownTelegramChatRecipients();
  if (!recipients.length) {
    if (!announcedNoKnownChats) {
      console.info(
        "[telegram] Nenhum chat conhecido; envie /start ao bot para registrar um chat e receber notificações.",
      );
      announcedNoKnownChats = true;
    }
    return 0;
  }
  announcedNoKnownChats = false;

  if (keyboard) {
    console.info(
      `[approval-debug] broadcast attempt recipients=${recipients.length} textLength=${text.length}`,
    );
  }
  const results = await Promise.allSettled(
    recipients.map((chatId) =>
      sendTelegramChunksToChat(telegram, chatId, text, keyboard)
    ),
  );
  let delivered = 0;
  for (let i = 0; i < results.length; i++) {
    const result = results[i];
    if (result.status === "fulfilled") {
      delivered++;
      if (keyboard) {
        console.info(
          `[approval-debug] broadcast delivered chat=...${
            String(recipients[i]).slice(-4)
          }`,
        );
      }
    }
    if (result.status === "rejected") {
      const reason: unknown = result.reason;
      // grammY errors from direct API calls bypass bot.catch; surface the
      // Telegram code (e.g. 403 blocked, 400 chat not found) for diagnosis.
      const detail = reason instanceof GrammyError
        ? `${reason.error_code} ${reason.description}`
        : formatError(reason);
      console.warn(
        `Telegram broadcast failed for chat ${
          String(recipients[i])
        }: ${detail}`,
      );
    }
  }
  if (keyboard && delivered === 0) {
    console.warn(
      `[approval-debug] broadcast delivered=0 recipients=${recipients.length} — prompt unreachable`,
    );
  }
  return delivered;
}

async function sendTelegramChunksToChat(
  telegram: Bot,
  chatId: number | string,
  text: string,
  keyboard?: InlineKeyboard,
): Promise<void> {
  const chunks = splitTelegramMessage(text);
  for (let i = 0; i < chunks.length; i++) {
    await telegram.api.sendMessage(chatId, chunks[i], {
      ...(i === chunks.length - 1 && keyboard
        ? { reply_markup: keyboard }
        : {}),
    });
  }
}

export function knownTelegramChatRecipients(): Array<number | string> {
  const recipients: Array<number | string> = [];
  const add = (chatId: number | string | null): void => {
    if (chatId === null) return;
    if (botId !== null && String(chatId) === String(botId)) return;
    const key = String(chatId);
    if (recipients.some((recipient) => String(recipient) === key)) return;
    recipients.push(chatId);
  };

  try {
    for (const chatId of listKnownTelegramChatIds()) {
      add(rawTelegramChatId(chatId));
    }
  } catch (error) {
    console.warn(`Failed to list known Telegram chats: ${formatError(error)}`);
  }
  return recipients;
}

export async function requestTelegramApproval(
  application: JobApplicationMessage,
): Promise<JobApplicationMessage | null> {
  if (!bot) {
    console.warn(
      `Telegram approval requested but bot is not running for application ${application.id}.`,
    );
    return null;
  }
  const recipients = knownTelegramChatRecipients();
  if (!recipients.length) {
    console.warn(
      `Telegram approval requested but no known chat for application ${application.id}; send /start to the bot to register a chat.`,
    );
    return null;
  }
  console.info(
    `[approval-debug] requestTelegramApproval id=${application.id} recipients=${recipients.length} timeoutMin=${env.APPROVAL_TIMEOUT_MINUTES} job="${application.job.title}"`,
  );

  const token = crypto.randomUUID().replace(/-/g, "").slice(0, 24);

  const resultPromise = new Promise<JobApplicationMessage | null>((resolve) => {
    const timer = setTimeout(() => {
      settlePendingApproval(token, null);
    }, Math.max(1, env.APPROVAL_TIMEOUT_MINUTES) * 60_000);
    pendingApprovals.set(token, {
      application: { ...application },
      resolve,
      timer,
    });
  });

  try {
    const delivered = await sendApprovalPrompt(token, { ...application });
    console.info(
      `[approval-debug] approval prompt handed to broadcast token=${token} delivered=${delivered} (per-chat delivery logged as broadcast delivered/failed)`,
    );
    if (delivered === 0) {
      // Nobody received the prompt (e.g. 400 chat not found / 401 token):
      // waiting for a click would stall the sequential SQS consumer until
      // the full approval timeout for an unreachable message.
      console.warn(
        `[approval-debug] approval prompt token=${token} reached 0 chats; settling immediately as rejected_or_timeout`,
      );
      settlePendingApproval(token, null);
    }
  } catch (error) {
    settlePendingApproval(token, null);
    throw error;
  }

  const result = await resultPromise;
  console.info(
    `[approval-debug] approval settled token=${token} outcome=${
      result ? "approved" : "rejected_or_timeout"
    }`,
  );
  return result;
}

function approvalKeyboard(token: string): InlineKeyboard {
  return new InlineKeyboard()
    .text("✅ Aprovar e enviar", `approve:${token}`)
    .text("✏️ Editar", `edit:${token}`)
    .row()
    .text("❌ Rejeitar", `reject:${token}`);
}

async function sendApprovalPrompt(
  token: string,
  application: JobApplicationMessage,
): Promise<number> {
  return await sendTelegramMessage(
    formatApplicationForApproval(application),
    approvalKeyboard(token),
  );
}

function settlePendingApproval(
  token: string,
  result: JobApplicationMessage | null,
): void {
  const pending = pendingApprovals.get(token);
  if (!pending) return;

  clearTimeout(pending.timer);
  pendingApprovals.delete(token);
  removePendingEditToken(token);
  pending.resolve(result);
}

function removePendingEditToken(token: string): void {
  for (const [chatKey, editToken] of pendingEdits) {
    if (editToken === token) pendingEdits.delete(chatKey);
  }
}

function registerHandlers(telegram: Bot): void {
  telegram.use(async (ctx, next) => {
    if (ctx.chat?.id !== undefined) {
      try {
        recordTelegramChat(ctx.chat.id, ctx.chat.type);
      } catch (error) {
        console.warn(
          `Failed to record Telegram chat id: ${formatError(error)}`,
        );
      }
    }
    // While a scraping run (/daily, /positions, cron) is in
    // progress, text messages get the standard busy reply and are dropped:
    // no intent classification and no new run is started. Callback queries
    // (approvals, pagination) and approval-edit texts are exempt.
    const chatKey = ctxChatKey(ctx);
    if (
      shouldBlockWhileScraping({
        busy: services?.isScrapingBusy?.() ?? false,
        hasPendingEdit: chatKey !== null && pendingEdits.has(chatKey),
        isTextMessage: ctx.message?.text !== undefined,
      })
    ) {
      await ctx.reply(SCRAPING_BUSY_MESSAGE);
      return;
    }
    await next();
  });

  telegram.on("message:text", async (ctx, next) => {
    const chatKey = ctxChatKey(ctx);
    if (chatKey === null) {
      await next();
      return;
    }

    const token = pendingEdits.get(chatKey);
    if (!token) {
      await next();
      return;
    }

    const rawText = ctx.message.text;
    const pending = pendingApprovals.get(token);
    if (!pending) {
      pendingEdits.delete(chatKey);
      await ctx.reply("Aprovação expirada ou já respondida.");
      return;
    }

    if (!rawText.trim()) {
      await ctx.reply("O texto do e-mail não pode ficar vazio.");
      return;
    }

    pending.application = { ...pending.application, coverLetter: rawText };
    pendingEdits.delete(chatKey);
    await sendApprovalPrompt(token, pending.application);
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
        "/id - mostrar o chat_id deste chat",
        "/profile - perfil extraído do CV",
        "/refresh - reler cv.pdf, recriar cv.md e reextrair perfil",
        "/positions - vagas mais recentes do seu perfil, 5 em 5 (botão próxima página)",
        "/positions <área> - vagas de uma área, ex: /positions financeiro",
        "/daily - executar rotina diária agora (vagas mais recentes primeiro)",
        "/status - status, contagens e configuração",
        "/stats - contagens locais",
        "/prune - apagar vagas vistas há mais de 1 mês",
        "/delete - apagar TODAS as tabelas do banco e esvaziar a fila SQS (pede confirmação)",
        "",
        "Aprovações de e-mail permitem aprovar, editar o corpo ou rejeitar.",
        "",
        "Exemplos:",
        "- vagas senior remotas de TypeScript para Brasil",
        "- senior TypeScript remote jobs in Europe",
        "- procure vagas de backend com email público",
      ].join("\n"),
    );
  });

  telegram.command("id", async (ctx) => {
    await ctx.reply(
      `chat_id: ${ctx.chat.id}\nchat_type: ${ctx.chat.type}`,
    );
  });

  telegram.command("profile", async (ctx) => {
    const profile = await getProfile();
    await replyLong(ctx, formatProfile(profile));
  });

  telegram.command("refresh", async (ctx) => {
    try {
      const rebuildCvFromPdf = services?.rebuildCvFromPdf;
      const result = rebuildCvFromPdf ? await rebuildCvFromPdf() : null;
      const force = shouldForceProfileReload(result);
      const profile = services?.profileExtractor
        ? await services.profileExtractor.reload(
          force ? { force: true } : undefined,
        )
        : null;
      await replyLong(ctx, buildRefreshReply(result, profile));
    } catch (error) {
      console.warn(
        "[telegram refresh] Falha ao recriar CV ou reextrair perfil:",
        formatError(error),
      );
      await replyLong(
        ctx,
        "❌ Não foi possível atualizar o CV e o perfil. Tente novamente mais tarde.",
      );
    }
  });

  telegram.command("status", async (ctx) => {
    const profile = await getProfile();
    const text = [
      "Status",
      `LLM_PROVIDER: ${readProvider()}`,
      `LLM disponível: ${services?.llm ? "sim" : "não"}`,
      `CV: ${env.CV_MD_PATH}`,
      `CV PDF (PT): ${
        await fileExists(env.CV_PDF_PATH_PTBR) ? "ok" : "ausente"
      } (${env.CV_PDF_PATH_PTBR})`,
      `CV PDF (EN): ${
        await fileExists(env.CV_PDF_PATH_EN) ? "ok" : "ausente"
      } (${env.CV_PDF_PATH_EN})`,
      `CV PDF legado: ${
        await fileExists(env.CV_PDF_PATH) ? "ok" : "ausente"
      } (${env.CV_PDF_PATH})`,
      `SQS_QUEUE_URL: ${env.SQS_QUEUE_URL ? "configurado" : "ausente"}`,
      `SQS_DLQ_URL: ${env.SQS_DLQ_URL ? "configurado" : "ausente"}`,
      `AWS_REGION: ${env.AWS_REGION}`,
      `SMTP: ${env.SMTP_HOST ? "configurado" : "ausente"}`,
      `MAX_EMAILS_PER_DAY: ${env.MAX_EMAILS_PER_DAY}`,
      `Cron: ${env.DAILY_CRON}`,
      `Aprovação Telegram: ${
        env.REQUIRE_TELEGRAM_APPROVAL
          ? "ligada"
          : "DESLIGADA (envio automático)"
      } (timeout ${env.APPROVAL_TIMEOUT_MINUTES} min)`,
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

  telegram.command("delete", async (ctx) => {
    // No early return for empty tables: the SQS queue may still hold items
    // even when every table is already empty, so confirmation is always
    // offered (the queue contents cannot be counted locally).
    const counts = safeAllTableCounts();

    const token = crypto.randomUUID().replace(/-/g, "").slice(0, 24);
    const timer = setTimeout(() => {
      pendingDeletions.delete(token);
    }, 5 * 60_000);
    pendingDeletions.set(token, timer);

    const keyboard = new InlineKeyboard()
      .text("✅ Confirmar exclusão", `delete_yes:${token}`)
      .text("❌ Cancelar", `delete_no:${token}`);
    await ctx.reply(
      [
        "⚠️ Exclusão permanente: TODAS as tabelas + fila SQS",
        `Vagas vistas: ${counts.seenJobs}`,
        `Candidaturas: ${counts.applications}`,
        `Emails enviados: ${counts.sentEmails}`,
        `Perfil em cache: ${counts.profileCache}`,
        `Chats do Telegram: ${counts.telegramChats}`,
        "",
        "Isso apaga TODOS os dados locais e esvazia a fila principal do SQS (inclui mensagens em trânsito).",
        "Após a exclusão, envie /start de novo para registrar seu chat; o perfil será reextraído do CV na próxima leitura.",
      ].join("\n"),
      { reply_markup: keyboard },
    );
  });

  telegram.command("positions", async (ctx) => {
    const term = typeof ctx.match === "string" ? ctx.match.trim() : "";
    if (term) {
      await runPositionsAndReply(ctx, term, term, true);
    } else {
      // Bare /positions is the profile shortlist: keep the MIN_MATCH_SCORE
      // gate on. Term/area browsing above stays ungated.
      await runPositionsAndReply(ctx, "", "vagas do seu perfil", false);
    }
  });

  telegram.command("daily", async (ctx) => {
    await runDailyAndReply(ctx);
  });

  telegram.on("message:text", async (ctx) => {
    const text = ctx.message.text.trim();
    if (!text || text.startsWith("/")) return;
    await handleNaturalLanguage(ctx, text);
  });

  telegram.callbackQuery(/^(approve|reject|edit):(.+)$/, async (ctx) => {
    const action = ctx.match[1];
    const token = ctx.match[2];
    const pending = pendingApprovals.get(token);
    await ctx.answerCallbackQuery(
      pending ? "Recebido." : "Aprovação expirada ou já respondida.",
    );
    if (!pending) return;

    await ctx.editMessageReplyMarkup().catch(() => undefined);

    if (action === "edit") {
      const chatKey = ctxChatKey(ctx);
      if (chatKey === null) return;
      pendingEdits.set(chatKey, token);
      const keyboard = new InlineKeyboard().text(
        "❌ Rejeitar",
        `reject:${token}`,
      );
      await ctx.reply(
        [
          "✏️ Envie agora o novo texto completo do e-mail.",
          "Sua próxima mensagem substituirá somente o corpo atual.",
          "Depois você verá o preview e precisará confirmar com “Aprovar e enviar”.",
        ].join("\n"),
        { reply_markup: keyboard },
      );
      return;
    }

    if (action === "approve") {
      settlePendingApproval(token, { ...pending.application });
      return;
    }

    settlePendingApproval(token, null);
  });

  telegram.callbackQuery(/^delete_(yes|no):(.+)$/, async (ctx) => {
    const action = ctx.match[1];
    const token = ctx.match[2];
    const timer = pendingDeletions.get(token);
    await ctx.answerCallbackQuery(
      timer
        ? (action === "yes" ? "Excluindo..." : "Cancelado.")
        : "Solicitação expirada ou já respondida.",
    );
    if (!timer) return;

    clearTimeout(timer);
    pendingDeletions.delete(token);
    await ctx.editMessageReplyMarkup().catch(() => undefined);

    if (action === "no") {
      await ctx.reply("Exclusão cancelada. Nenhum dado foi apagado.");
      return;
    }

    try {
      const result = await deleteAllData(services?.purgeQueue);
      await replyLong(ctx, buildDeleteReply(result));
    } catch (error) {
      await ctx.reply(`Falha ao apagar dados: ${formatError(error)}`);
    }
  });

  telegram.callbackQuery(/^pos_next:(.+)$/, async (ctx) => {
    const token = ctx.match[1];
    const pending = pendingPositions.get(token);
    await ctx.answerCallbackQuery(
      pending
        ? "Carregando próximas vagas..."
        : "Sessão expirada. Rode /positions de novo.",
    ).catch(() => undefined);
    if (!pending) return;

    const nextOffset = pending.offset + POSITIONS_PAGE_SIZE;
    if (nextOffset >= pending.jobs.length) return;
    try {
      await sendPositionsPage(ctx, token, nextOffset);
    } catch (error) {
      // Keep the old offset and the old "Próxima página" button so the user
      // can tap again instead of losing the page to a transient failure.
      console.warn(
        `[telegram positions] failed to send page at offset ${nextOffset}: ${
          describeTelegramError(error)
        }`,
      );
      await retryTelegramSend(() =>
        ctx.reply(
          "⚠️ Falha de rede ao carregar as vagas. Toque em “Próxima página” de novo.",
        )
      ).catch(() => undefined);
      return;
    }
    pendingPositions.set(token, { ...pending, offset: nextOffset });
    await ctx.editMessageReplyMarkup().catch(() => undefined);
  });

  telegram.callbackQuery(/^pos_area:(.+)$/, async (ctx) => {
    if (services?.isScrapingBusy?.()) {
      await ctx.answerCallbackQuery(SCRAPING_BUSY_MESSAGE);
      return;
    }
    const area = findPositionArea(ctx.match[1]);
    await ctx.answerCallbackQuery(
      area ? `Buscando: ${area.label}` : "Área inválida.",
    );
    if (!area) return;

    await ctx.editMessageReplyMarkup().catch(() => undefined);
    await runPositionsAndReply(ctx, area.query, area.label, true);
  });
}

async function handleNaturalLanguage(
  ctx: Context,
  text: string,
): Promise<void> {
  const intent = await classifyIntent(text);
  if (intent.intent === "search_jobs") {
    const query = intent.query || text;
    await runPositionsAndReply(ctx, query, query, true);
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

async function runPositionsAndReply(
  ctx: Context,
  query: string,
  label: string,
  ignoreMatchFilter: boolean,
): Promise<void> {
  if (!services) {
    await ctx.reply("Serviços indisponíveis.");
    return;
  }
  await ctx.reply(`🔎 Buscando vagas: ${truncate(label, 200)}...`);
  // Background like /daily: awaiting here would block grammy's sequential
  // update loop, so the busy reply could not reach the user until the
  // search had already finished.
  void (async () => {
    try {
      const jobs = await services.runSearch(query, POSITIONS_LIMIT, {
        ignoreMatchFilter,
        skipContactEnrichment: true,
        recordSeen: false,
        maxEvaluations: POSITIONS_LIMIT,
        recentFirst: true,
      });
      if (!jobs.length) {
        await ctx.reply(
          [
            "Nenhuma vaga encontrada agora para essa busca.",
            "Escolha uma área abaixo ou rode /positions <termo>, ex: /positions financeiro.",
          ].join("\n"),
          { reply_markup: positionsAreaKeyboard() },
        );
        return;
      }
      await sendPositionsPage(ctx, storePendingPositions(jobs, label));
    } catch (error) {
      await replyLong(ctx, `Falha na busca: ${formatError(error)}`);
    }
  })().catch((error) =>
    console.warn(
      `[telegram positions] background run failed: ${formatError(error)}`,
    )
  );
}

function storePendingPositions(jobs: ScoredJob[], label: string): string {
  const token = crypto.randomUUID().replace(/-/g, "").slice(0, 24);
  const timer = setTimeout(() => {
    pendingPositions.delete(token);
  }, POSITIONS_TTL_MS);
  pendingPositions.set(token, { jobs, offset: 0, label, timer });
  return token;
}

/**
 * Whether a Telegram API failure is transient and worth retrying:
 * network-level HttpError (ECONNRESET, socket hang up) and GrammyError
 * 429 (rate limited) or 5xx (server-side). Per-chat failures such as
 * 400/403 are not retryable at this layer.
 */
export function isRetryableTelegramError(error: unknown): boolean {
  if (error instanceof HttpError) return true;
  if (error instanceof GrammyError) {
    return error.error_code === 429 || error.error_code >= 500;
  }
  return false;
}

/** GrammyError codes that mean the bot configuration itself is broken. */
export function isFatalTelegramError(error: unknown): boolean {
  return error instanceof GrammyError &&
    (error.error_code === 401 || error.error_code === 409);
}

/**
 * One-line, token-safe description of a Telegram failure for logs.
 * Deliberately excludes HttpError.cause: the underlying fetch error
 * embeds the full api.telegram.org URL, bot token included.
 */
export function describeTelegramError(error: unknown): string {
  if (error instanceof GrammyError) {
    return `${error.method} ${error.error_code} ${error.description}`;
  }
  if (error instanceof HttpError) return error.message;
  return formatError(error);
}

export interface TelegramRetryOptions {
  maxRetries?: number;
  baseDelayMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

/**
 * Runs a Telegram send operation, retrying transient failures (see
 * isRetryableTelegramError) with exponential backoff. Bounded so a
 * network outage cannot block grammY's sequential polling loop.
 */
export async function retryTelegramSend<T>(
  operation: () => Promise<T>,
  options: TelegramRetryOptions = {},
): Promise<T> {
  const maxRetries = options.maxRetries ?? 2;
  const baseDelayMs = options.baseDelayMs ?? 500;
  const sleep = options.sleep ??
    ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  for (let attempt = 0;; attempt++) {
    try {
      return await operation();
    } catch (error) {
      if (attempt >= maxRetries || !isRetryableTelegramError(error)) {
        throw error;
      }
      const delayMs = baseDelayMs * 2 ** attempt;
      console.warn(
        `[telegram] retryable send failed (${
          describeTelegramError(error)
        }); retry ${attempt + 1}/${maxRetries} in ${delayMs}ms`,
      );
      await sleep(delayMs);
    }
  }
}

async function sendPositionsPage(
  ctx: Context,
  token: string,
  offset?: number,
): Promise<void> {
  const pending = pendingPositions.get(token);
  if (!pending) return;
  const page = positionsPage(pending.jobs, offset ?? pending.offset);
  for (let i = 0; i < page.items.length; i++) {
    const item = page.items[i];
    await retryTelegramSend(() =>
      ctx.reply(formatPositionJob(item, page.offset + i + 1))
    );
  }
  const control = [
    `📄 ${pending.label} — Página ${page.pageNumber}/${page.totalPages} • Vagas ${
      page.offset + 1
    }-${page.offset + page.items.length} de ${page.total}`,
    ...(page.hasNext
      ? []
      : ["🏁 Fim da lista. Rode /positions de novo para atualizar."]),
  ].join("\n");
  await retryTelegramSend(() =>
    ctx.reply(
      control,
      page.hasNext
        ? {
          reply_markup: new InlineKeyboard().text(
            "Próxima página ➡️",
            `pos_next:${token}`,
          ),
        }
        : {},
    )
  );
}

function positionsAreaKeyboard(): InlineKeyboard {
  const keyboard = new InlineKeyboard();
  POSITIONS_AREAS.forEach((area, index) => {
    keyboard.text(area.label, `pos_area:${area.slug}`);
    if (index % 2 === 1) keyboard.row();
  });
  return keyboard;
}

export function positionsPage(jobs: ScoredJob[], offset: number) {
  const start = Math.max(0, offset);
  const items = jobs.slice(start, start + POSITIONS_PAGE_SIZE);
  return {
    items,
    offset: start,
    pageNumber: Math.floor(start / POSITIONS_PAGE_SIZE) + 1,
    totalPages: Math.max(1, Math.ceil(jobs.length / POSITIONS_PAGE_SIZE)),
    hasNext: start + POSITIONS_PAGE_SIZE < jobs.length,
    total: jobs.length,
  };
}

/**
 * Posting date as `dd/mm/yyyy` (UTC, so the day never shifts with the
 * server timezone), or "não informada" when missing/invalid.
 */
function formatPostedAt(postedAt: string | undefined): string {
  if (!postedAt) return "não informada";
  const date = new Date(postedAt);
  if (Number.isNaN(date.getTime())) return "não informada";
  const day = String(date.getUTCDate()).padStart(2, "0");
  const month = String(date.getUTCMonth() + 1).padStart(2, "0");
  return `${day}/${month}/${date.getUTCFullYear()}`;
}

export function formatPositionJob(item: ScoredJob, position: number): string {
  const job = item.job;
  const evaluation = item.evaluation;
  const contact = job.contactEmail ||
    job.contactEmails?.filter(Boolean).join(", ");
  const description = truncate(
    stripHtml(job.description),
    POSITIONS_DESCRIPTION_LENGTH,
  );
  return [
    `💼 ${position}. ${job.title}${job.company ? ` — ${job.company}` : ""}`,
    `Publicada: ${formatPostedAt(job.postedAt)}`,
    `Compatibilidade: ${evaluation.matchScore}/100`,
    `Fonte: ${job.source}`,
    `Localização: ${
      job.location || job.country || (job.remote ? "Remote" : "não informada")
    }`,
    evaluation.coverLetterLanguage || evaluation.jobLanguage
      ? `Idioma: ${evaluation.coverLetterLanguage || evaluation.jobLanguage}`
      : "",
    // The posting URL identifies the specific job; applyUrl can point at a
    // generic board/apply page, so it is only a fallback.
    `Link: ${job.url || job.applyUrl}`,
    contact ? `E-mail do recrutador: ${contact}` : "",
    description ? `Descrição: ${description}` : "",
    evaluation.matchReasons.length
      ? `Por quê: ${evaluation.matchReasons.slice(0, 2).join("; ")}`
      : "",
  ].filter(Boolean).join("\n");
}

async function runDailyAndReply(ctx: Context): Promise<void> {
  if (!services) {
    await ctx.reply("Serviços indisponíveis.");
    return;
  }
  await ctx.reply(
    "⏳ Rodando rotina diária em segundo plano... O resumo chega aqui ao final e as aprovações chegam durante a execução.",
  );
  // Run in the background: awaiting here would block grammy's sequential
  // update loop and delay approval callback queries (✅/✏️/❌) until the
  // whole routine finished evaluating every job.
  void (async () => {
    try {
      const result = await services.runDaily();
      await replyLong(ctx, formatDailyResult(result));
    } catch (error) {
      await replyLong(
        ctx,
        `Falha na rotina diária: ${formatError(error)}`,
      ).catch(() => undefined);
    }
  })().catch((error) =>
    console.warn(
      `[telegram daily] background run failed: ${formatError(error)}`,
    )
  );
}

async function chat(ctx: Context, text: string): Promise<void> {
  if (!services?.llm) {
    await replyLong(
      ctx,
      "LLM não configurado. Posso buscar vagas com /positions, atualizar perfil com /refresh e ver status com /status.",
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

export function shouldForceProfileReload(
  result: CvPdfToMarkdownResult | null,
): boolean {
  return result?.status === "converted";
}

export function buildRefreshReply(
  result: CvPdfToMarkdownResult | null,
  profile: CandidateProfile | null,
): string {
  if (!profile) {
    return "❌ ProfileExtractor não disponível. Não foi possível reextrair o perfil.";
  }

  const currentProfile = formatProfile(profile);
  if (!result) {
    return `Reextraindo perfil a partir de cv.md...\n\n${currentProfile}`;
  }

  switch (result.status) {
    case "converted":
      return `✅ CV recriado a partir de cv.pdf.\n\n${currentProfile}`;
    case "pdf_missing":
    case "pdf_not_file":
      return `⚠️ PDF (cv.pdf) não encontrado. O cv.md foi mantido como estava.\n\n${currentProfile}`;
    case "no_text":
      return `⚠️ Nenhum texto pôde ser extraído do PDF. O cv.md foi mantido como estava.\n\n${currentProfile}`;
    case "failed":
      return `❌ Falha ao recriar o CV a partir do PDF: ${
        result.error ?? "erro desconhecido"
      }\n\nO cv.md anterior foi mantido.\n\n${currentProfile}`;
    case "md_not_empty":
      // Unreachable on a forced rebuild; kept for exhaustive status handling.
      return `ℹ️ O cv.md já possuía conteúdo e foi mantido.\n\n${currentProfile}`;
    default: {
      const _exhaustive: never = result.status;
      return String(_exhaustive);
    }
  }
}

export interface DeleteAllResult {
  removed: AllTableCounts | null;
  queuePurged: boolean;
  errors: string[];
}

/**
 * Purges the main SQS queue first, then truncates every DB table. Purge
 * first so rows recorded while draining pre-purge in-flight messages are
 * still cleaned by the truncate right after. Both steps are attempted even
 * if the other fails; failures are collected and reported, never swallowed.
 */
export async function deleteAllData(
  purgeQueue?: () => Promise<void>,
): Promise<DeleteAllResult> {
  const errors: string[] = [];
  let queuePurged = false;
  if (!purgeQueue) {
    errors.push("fila SQS não configurada (purge indisponível)");
  } else {
    try {
      await purgeQueue();
      queuePurged = true;
    } catch (error) {
      errors.push(`fila SQS: ${formatError(error)}`);
    }
  }

  let removed: AllTableCounts | null = null;
  try {
    removed = truncateAllTables();
  } catch (error) {
    errors.push(`banco de dados: ${formatError(error)}`);
  }

  return { removed, queuePurged, errors };
}

export function buildDeleteReply(result: DeleteAllResult): string {
  const complete = result.removed !== null && result.queuePurged;
  const lines = [
    complete ? "✅ Exclusão concluída:" : "⚠️ Exclusão parcial:",
  ];
  if (result.removed) {
    lines.push(
      `Banco de dados (todas as tabelas): vagas vistas ${result.removed.seenJobs}, candidaturas ${result.removed.applications}, emails enviados ${result.removed.sentEmails}, perfil em cache ${result.removed.profileCache}, chats do Telegram ${result.removed.telegramChats}`,
    );
  }
  lines.push(
    result.queuePurged
      ? "Fila SQS principal: esvaziada"
      : "Fila SQS principal: NÃO esvaziada",
  );
  for (const error of result.errors) lines.push(`Erro: ${error}`);
  lines.push(
    "",
    "Envie /start de novo para registrar seu chat; o perfil será reextraído do CV na próxima leitura.",
  );
  return lines.join("\n");
}

function ctxChatKey(ctx: Context): string | null {
  return ctx.chat?.id === undefined ? null : String(ctx.chat.id);
}

function formatDailyResult(result: DailyRoutineResult): string {
  return [
    "Rotina diária concluída",
    `Vagas: ${result.scraped}`,
    `Novas: ${result.newJobs}`,
    `Avaliadas: ${result.evaluated}`,
    `Com email de contato: ${result.matched}`,
    `SQS: ${result.queued}`,
    `Sem contato: ${result.skippedNoContact}`,
    `Falhas: ${result.failed}`,
    `Antigas removidas: ${result.prunedOldJobs}`,
  ].join("\n");
}

export function formatApplicationForApproval(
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
    application.coverLetter,
    "",
    `Anexo: ${
      cvPdfPathForVariant(cvVariantForApplication(application))
    } (enviado como cv.pdf)`,
    "",
    "✏️ Editar substitui somente o corpo; nada é enviado antes da confirmação.",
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

function rawTelegramChatId(rawValue: string): number | string | null {
  const raw = rawValue.trim();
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

function safeAllTableCounts(): AllTableCounts {
  try {
    return getAllTableCounts();
  } catch {
    return {
      seenJobs: 0,
      applications: 0,
      sentEmails: 0,
      profileCache: 0,
      telegramChats: 0,
    };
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
