import nodemailer from "npm:nodemailer";
import { env } from "../../config/env.ts";
import { countSentEmailsSince, getLastSentEmailAt } from "../../db/database.ts";
import { randomBetween, safeHeader, sleep } from "../../utils/text.ts";
import { resolveApplicationLanguage } from "../../utils/language.ts";
import type { JobApplicationMessage } from "../queue/SQSService.ts";

/** CV PDF variant attached to an application, chosen by job language. */
export type CvVariant = "ptbr" | "en";

export function cvVariantForApplication(
  application: Pick<
    JobApplicationMessage,
    "jobLanguage" | "coverLetterLanguage"
  >,
): CvVariant {
  return resolveApplicationLanguage(
      application.jobLanguage,
      application.coverLetterLanguage,
    ) === "pt"
    ? "ptbr"
    : "en";
}

export function cvPdfPathForVariant(variant: CvVariant): string {
  return variant === "ptbr" ? env.CV_PDF_PATH_PTBR : env.CV_PDF_PATH_EN;
}

/**
 * Attachment candidates in order: the variant matching the job language,
 * then the other variant, then the legacy `CV_PDF_PATH` — deduplicated.
 */
export function cvAttachmentCandidates(
  application: Pick<
    JobApplicationMessage,
    "jobLanguage" | "coverLetterLanguage"
  >,
): string[] {
  const preferred = cvVariantForApplication(application);
  const other: CvVariant = preferred === "ptbr" ? "en" : "ptbr";
  return [
    ...new Set([
      cvPdfPathForVariant(preferred),
      cvPdfPathForVariant(other),
      env.CV_PDF_PATH || "data/cv.pdf",
    ]),
  ];
}

/**
 * First existing candidate file. Falls back to the other language's CV
 * (and finally the legacy path) when the preferred variant is missing;
 * throws {@link MissingCVAttachmentError} only when no candidate exists.
 */
export async function resolveCvAttachmentPath(
  application: Pick<
    JobApplicationMessage,
    "jobLanguage" | "coverLetterLanguage"
  >,
): Promise<string> {
  const candidates = cvAttachmentCandidates(application);
  for (const [index, candidate] of candidates.entries()) {
    let stat: Deno.FileInfo;
    try {
      stat = await Deno.stat(candidate);
    } catch (error) {
      if (error instanceof Deno.errors.NotFound) continue;
      throw error;
    }
    if (!stat.isFile) continue;
    if (index > 0) {
      console.warn(
        `[mailer] Preferred CV attachment not found; using fallback attachment: ${candidate}`,
      );
    }
    return candidate;
  }
  throw new MissingCVAttachmentError(candidates[0], candidates);
}

export class DailyEmailLimitReached extends Error {
  constructor(readonly sentToday: number, readonly maxPerDay: number) {
    super(`Daily email limit reached: ${sentToday}/${maxPerDay}`);
    this.name = "DailyEmailLimitReached";
  }
}

export class MissingCVAttachmentError extends Error {
  constructor(readonly path: string, readonly attempted: string[] = [path]) {
    super(
      `Required CV attachment not found or not a file: ${path}. ` +
        `Tried (in order): ${attempted.join(", ")}. ` +
        `Provide data/cv/CV_PTBR.pdf and/or data/cv/CV_EN.pdf ` +
        `(CV_PDF_PATH_PTBR/CV_PDF_PATH_EN) or the legacy data/cv.pdf.`,
    );
    this.name = "MissingCVAttachmentError";
  }
}

export interface SMTPSendResult {
  messageId?: string;
  accepted?: string[];
  rejected?: string[];
  response?: string;
}

export class SMTPMailer {
  private readonly transporter;
  private lastSentAtMs: number | null = null;

  constructor() {
    this.transporter = nodemailer.createTransport(getSMTPTransportOptions());
  }

  async verify(): Promise<void> {
    await this.transporter.verify();
  }

  async sendApplication(
    application: JobApplicationMessage,
  ): Promise<SMTPSendResult> {
    const recipient = (application.recipientEmail ?? application.contactEmail)
      .trim().toLowerCase();
    if (!recipient) throw new Error("Application contactEmail is empty.");
    if (!env.SMTP_HOST) throw new Error("SMTP_HOST is required.");
    if (!env.SMTP_FROM) {
      throw new Error(
        "SMTP_FROM or SMTP_USER is required for the From address.",
      );
    }
    if (env.SMTP_AUTH) {
      if (!env.SMTP_USER) throw new Error("SMTP_USER is required.");
      if (!env.SMTP_PASS) throw new Error("SMTP_PASS is required.");
    }

    await this.applyRateLimit();

    // Portuguese jobs get CV_PTBR.pdf, every other job CV_EN.pdf (derived
    // from the message languages; falls back to the other CV/legacy path).
    // Recipient-facing filename stays generic: cv.pdf.
    const cvPdfPath = await resolveCvAttachmentPath(application);

    const info = await this.transporter.sendMail({
      from: {
        name: env.SMTP_FROM_NAME || env.APP_NAME,
        address: env.SMTP_FROM,
      },
      to: recipient,
      subject: safeHeader(application.subject),
      text: application.coverLetter,
      attachments: [
        {
          filename: "cv.pdf",
          path: cvPdfPath,
          contentType: "application/pdf",
        },
      ],
      headers: {
        "X-Find-Job-Vdanviel-Application-ID": application.id,
      },
    });

    this.lastSentAtMs = Date.now();
    return {
      messageId: info.messageId,
      accepted: info.accepted?.map(String),
      rejected: info.rejected?.map(String),
      response: info.response,
    };
  }

  async close(): Promise<void> {
    this.transporter.close();
  }

  private async applyRateLimit(): Promise<void> {
    const maxPerDay = Math.max(0, env.MAX_EMAILS_PER_DAY ?? 40);
    await this.assertDailyLimit(maxPerDay);

    const minDelay = Math.max(0, env.MIN_SEND_DELAY_MS);
    const maxDelay = Math.max(minDelay, env.MAX_SEND_DELAY_MS);
    const targetDelay = randomBetween(minDelay, maxDelay);
    const lastSentAtMs = this.lastSentAtMs ?? readLastSentAtMs();
    if (lastSentAtMs && targetDelay > 0) {
      const elapsed = Date.now() - lastSentAtMs;
      if (elapsed < targetDelay) await sleep(targetDelay - elapsed);
    }

    await this.assertDailyLimit(maxPerDay);
  }

  private async assertDailyLimit(maxPerDay: number): Promise<void> {
    if (maxPerDay <= 0) throw new DailyEmailLimitReached(0, maxPerDay);
    const sentToday = countSentEmailsSince(startOfDayISO());
    if (sentToday >= maxPerDay) {
      throw new DailyEmailLimitReached(sentToday, maxPerDay);
    }
  }
}

export function getSMTPTransportOptions() {
  const port = env.SMTP_PORT > 0 ? env.SMTP_PORT : 465;
  const secure = env.SMTP_SECURE ?? port === 465;
  const requireTLS = env.SMTP_REQUIRE_TLS ?? (!secure && port === 587);
  const auth = env.SMTP_AUTH
    ? { user: env.SMTP_USER, pass: smtpPassword(env.SMTP_HOST, env.SMTP_PASS) }
    : undefined;

  return {
    host: env.SMTP_HOST,
    port,
    secure,
    requireTLS,
    ...(auth ? { auth } : {}),
    // Conservative sending; application rate limiting is additionally applied.
    pool: true,
    maxConnections: 1,
    maxMessages: 20,
  };
}

function smtpPassword(host: string, password: string): string {
  // Preserve Gmail App Password convenience without altering passwords for
  // arbitrary SMTP providers, whose passwords may legitimately contain spaces.
  return host.toLowerCase() === "smtp.gmail.com"
    ? password.replace(/\s+/g, "")
    : password;
}

function readLastSentAtMs(): number | null {
  const lastSentAt = getLastSentEmailAt();
  if (!lastSentAt) return null;
  const parsed = Date.parse(lastSentAt);
  return Number.isNaN(parsed) ? null : parsed;
}

function startOfDayISO(): string {
  const date = new Date();
  date.setHours(0, 0, 0, 0);
  return date.toISOString();
}
