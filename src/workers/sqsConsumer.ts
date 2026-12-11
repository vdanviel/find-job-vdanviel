import { env } from "../config/env.ts";
import {
  isEmailSent,
  markSeenJobStatus,
  recordApplication,
  recordSentEmail,
} from "../db/database.ts";
import { notifyTelegram, requestTelegramApproval } from "../bot/telegram.ts";
import {
  DailyEmailLimitReached,
  SMTPMailer,
} from "../services/mailer/SMTPMailer.ts";
import {
  type JobApplicationMessage,
  parseApplicationMessage,
  type SQSMessage,
  SQSService,
} from "../services/queue/SQSService.ts";
import { isValidContactEmail } from "../scrapers/contactExtractor.ts";
import { sleep } from "../utils/text.ts";

export type ProcessOutcome = "delete" | "retry";
export type ConsumerStop = () => void;

let consumerRunning = false;
let stopRequested = false;

export async function startSQSConsumer(
  sqs = new SQSService(),
  mailer = new SMTPMailer(),
): Promise<ConsumerStop> {
  if (consumerRunning) throw new Error("SQS consumer already running.");
  consumerRunning = true;
  stopRequested = false;

  const loop = consumeLoop(sqs, mailer);
  return () => {
    stopRequested = true;
    consumerRunning = false;
    void loop.catch(() => undefined);
  };
}

async function consumeLoop(
  sqs: SQSService,
  mailer: SMTPMailer,
): Promise<void> {
  console.info(
    "SQS consumer started: long polling + visibility timeout + delete-after-send + local idempotency.",
  );
  while (!stopRequested) {
    try {
      const messages = await sqs.receiveMessages();
      for (const message of messages) {
        if (stopRequested) break;
        const outcome = await processSQSMessage(message, sqs, mailer);
        if (outcome === "delete") await sqs.deleteMessage(message);
      }
    } catch (error) {
      console.error(
        `SQS consumer receive/process loop error: ${formatError(error)}`,
      );
      await notifyTelegram(`❌ Erro no worker SQS: ${formatError(error)}`)
        .catch(() => undefined);
      await sleep(5_000);
    }
  }
  await mailer.close().catch(() => undefined);
}

export async function processSQSMessage(
  message: SQSMessage,
  sqs: SQSService,
  mailer: SMTPMailer,
  requestApproval: (
    application: JobApplicationMessage,
  ) => Promise<JobApplicationMessage | null> = requestTelegramApproval,
): Promise<ProcessOutcome> {
  let application: JobApplicationMessage;
  try {
    application = parseApplicationMessage(message);
  } catch (error) {
    return await sendToDeadLetterAndReturn(sqs, message, error, {
      reason: "invalid_message",
    });
  }

  const recipientEmail =
    (application.recipientEmail ?? application.contactEmail).trim()
      .toLowerCase();
  const applicationId = application.id;

  if (!isValidContactEmail(recipientEmail)) {
    const error = new Error(
      `Invalid or filtered recruitment contact email: ${recipientEmail}`,
    );
    return await sendToDeadLetterAndReturn(sqs, message, error, {
      applicationId,
      reason: "invalid_contact",
    });
  }

  if (await isEmailSent(applicationId, application.jobId, recipientEmail)) {
    markSeenJobStatus(application.jobId, "sent");
    recordApplication({
      id: applicationId,
      jobId: application.jobId,
      status: "duplicate_skipped",
      contactEmail: recipientEmail,
      payload: application,
    });
    await notifyTelegram(
      `↩️ Candidatura já enviada; mensagem duplicada ignorada.\n${application.job.title} → ${recipientEmail}\nEmpresa: ${
        application.job.company || "não informada"
      }`,
    ).catch(() => undefined);
    return "delete";
  }

  try {
    let applicationToSend: JobApplicationMessage = {
      ...application,
      contactEmail: recipientEmail,
      recipientEmail,
    };

    if (env.REQUIRE_TELEGRAM_APPROVAL) {
      // The approval wait (default 60 min) far exceeds the receive
      // VisibilityTimeout (default 600s). Extend visibility before asking,
      // otherwise the message reappears in the queue while we are still
      // waiting and can be reprocessed (duplicate approval prompts).
      const approvalVisibilitySeconds = Math.max(
        env.SQS_VISIBILITY_TIMEOUT,
        Math.max(1, env.APPROVAL_TIMEOUT_MINUTES) * 60 + 300,
      );
      await sqs.changeMessageVisibility(message, approvalVisibilitySeconds)
        .catch((error) =>
          console.warn(
            `Failed to extend visibility for approval of ${applicationId}: ${
              formatError(error)
            }`,
          )
        );
      console.info(
        `[approval-debug] consumer requesting approval applicationId=${applicationId} jobId=${application.jobId} timeoutMin=${env.APPROVAL_TIMEOUT_MINUTES}`,
      );
      const approvalStartedAt = Date.now();
      const approvedApplication = await requestApproval(applicationToSend);
      console.info(
        `[approval-debug] consumer approval ${
          approvedApplication ? "approved" : "rejected_or_timeout"
        } applicationId=${applicationId} elapsedMs=${
          Date.now() - approvalStartedAt
        }`,
      );
      if (!approvedApplication) {
        recordApplication({
          id: applicationId,
          jobId: application.jobId,
          status: "rejected_or_approval_timeout",
          contactEmail: recipientEmail,
          payload: application,
        });
        markSeenJobStatus(application.jobId, "rejected");
        await notifyTelegram(
          `🚫 Candidatura não enviada (rejeitada ou aprovação expirada): ${application.job.title}\nEmpresa: ${
            application.job.company || "não informada"
          }`,
        ).catch(() => undefined);
        return "delete";
      }

      applicationToSend = {
        ...approvedApplication,
        contactEmail: recipientEmail,
        recipientEmail,
      };
    }

    await notifyTelegram(
      `📨 Enviando candidatura: ${application.job.title} → ${recipientEmail}\nEmpresa: ${
        application.job.company || "não informada"
      }`,
    ).catch(() => undefined);
    const result = await mailer.sendApplication(applicationToSend);

    // Record idempotency only after SMTP accepted the message. A unique DB key
    // prevents duplicate records; `isEmailSent` prevents duplicate sends.
    recordSentEmail({
      id: applicationId,
      jobId: application.jobId,
      contactEmail: recipientEmail,
      subject: applicationToSend.subject,
      coverLetter: applicationToSend.coverLetter,
      gmailMessageId: result.messageId,
    });
    recordApplication({
      id: applicationId,
      jobId: application.jobId,
      status: "sent",
      contactEmail: recipientEmail,
      payload: { application: applicationToSend, result },
    });
    markSeenJobStatus(application.jobId, "sent", applicationToSend.matchScore);

    await notifyTelegram(
      [
        `✅ Candidatura enviada: ${application.job.title}`,
        `Empresa: ${application.job.company || "não informada"}`,
        `Destinatário: ${recipientEmail}`,
        `Assunto: ${application.subject}`,
        result.messageId ? `SMTP message id: ${result.messageId}` : "",
      ].filter(Boolean).join("\n"),
    ).catch(() => undefined);
    return "delete"; // Only delete SQS after sending succeeds (or duplicate/rejected handling).
  } catch (error) {
    console.error(`Application ${applicationId} failed: ${formatError(error)}`);
    recordApplication({
      id: applicationId,
      jobId: application.jobId,
      status: "failed_retry",
      contactEmail: recipientEmail,
      payload: { application, error: formatError(error) },
    });
    await notifyTelegram(
      `⚠️ Falha enviando candidatura; será retried se permitido.\n${application.job.title}\nEmpresa: ${
        application.job.company || "não informada"
      }\n${formatError(error)}`,
    ).catch(() => undefined);

    if (error instanceof DailyEmailLimitReached) {
      await sqs.changeMessageVisibility(message, secondsUntilMidnight()).catch(
        () => undefined,
      );
      return "retry";
    }

    const receiveCount = Number(
      message.Attributes?.ApproximateReceiveCount ?? 1,
    );
    if (receiveCount >= Math.max(1, env.SQS_MAX_RECEIVE_COUNT)) {
      return await sendToDeadLetterAndReturn(sqs, message, error, {
        applicationId,
        receiveCount,
      });
    }
    return "retry";
  }
}

async function sendToDeadLetterAndReturn(
  sqs: SQSService,
  message: SQSMessage,
  error: unknown,
  metadata: Record<string, unknown>,
): Promise<ProcessOutcome> {
  // Only return `delete` after DLQ accepts the message. If sending to DLQ
  // throws, this rejects; original remains available for SQS redrive. Without
  // an explicit DLQ, don't drop poison messages.
  if (!env.SQS_DLQ_URL) return "retry";
  await sqs.sendToDeadLetterQueue(message.Body ?? "", error, {
    ...metadata,
    messageId: message.MessageId,
  });
  await notifyTelegram(`🪦 Mensagem movida para DLQ: ${formatError(error)}`)
    .catch(() => undefined);
  return "delete";
}

function secondsUntilMidnight(): number {
  const now = new Date();
  const midnight = new Date(now);
  midnight.setHours(24, 0, 0, 0);
  return Math.max(60, Math.ceil((midnight.getTime() - now.getTime()) / 1000));
}

function formatError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
