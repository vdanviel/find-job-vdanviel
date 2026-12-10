import { assertEquals } from "jsr:@std/assert";
import { closeDatabase, get, initDatabase } from "../../src/db/database.ts";
import type { SMTPMailer } from "../../src/services/mailer/SMTPMailer.ts";
import {
  type JobApplicationMessage,
  type SQSMessage,
  type SQSService,
} from "../../src/services/queue/SQSService.ts";
import { processSQSMessage } from "../../src/workers/sqsConsumer.ts";

function application(): JobApplicationMessage {
  return {
    type: "job_application",
    id: "application-1",
    jobId: "job-1",
    job: {
      id: "job-1",
      source: "test",
      title: "Software Engineer",
      company: "Company",
      description: "Build useful software.",
      url: "https://company.com/jobs/1",
    },
    contactEmail: "hr@company.com",
    recipientEmail: "hr@company.com",
    subject: "Application - Software Engineer",
    coverLetter: "Original body",
    coverLetterLanguage: "English",
    jobLanguage: "en",
    matchScore: 90,
    createdAt: "2026-12-10T12:00:00.000Z",
  };
}

function message(app: JobApplicationMessage): SQSMessage {
  return { MessageId: "message-1", Body: JSON.stringify(app) };
}

async function database(): Promise<void> {
  closeDatabase();
  await initDatabase(":memory:");
}

function sqs(): SQSService {
  return {
    changeMessageVisibility: async () => {},
  } as unknown as SQSService;
}

Deno.test("edited cover letter is sent and recorded instead of original", async () => {
  await database();
  const previous = Deno.env.get("REQUIRE_TELEGRAM_APPROVAL");
  Deno.env.set("REQUIRE_TELEGRAM_APPROVAL", "true");

  try {
    const original = application();
    const editedBody = "Edited first line\n\nEdited second line.\n";
    const approvalApplications: JobApplicationMessage[] = [];
    const sentApplications: JobApplicationMessage[] = [];

    const mailer = {
      sendApplication: async (app: JobApplicationMessage) => {
        sentApplications.push(app);
        return { messageId: "smtp-1" };
      },
    } as unknown as SMTPMailer;

    const outcome = await processSQSMessage(
      message(original),
      sqs(),
      mailer,
      async (approvalDraft) => {
        approvalApplications.push(approvalDraft);
        return { ...approvalDraft, coverLetter: editedBody };
      },
    );

    const approvalApplication = approvalApplications[0];
    const sentApplication = sentApplications[0];

    assertEquals(outcome, "delete");
    assertEquals(approvalApplication?.coverLetter, original.coverLetter);
    assertEquals(sentApplication?.coverLetter, editedBody);
    assertEquals(sentApplication?.subject, original.subject);
    assertEquals(sentApplication?.contactEmail, original.contactEmail);
    assertEquals(sentApplication?.recipientEmail, original.recipientEmail);
    assertEquals(sentApplication?.job.title, original.job.title);
    assertEquals(original.coverLetter, "Original body");

    const sentEmail = get<{ cover_letter: string; subject: string }>(
      "SELECT cover_letter, subject FROM sent_emails WHERE id = ?",
      [original.id],
    );
    assertEquals(sentEmail?.cover_letter, editedBody);
    assertEquals(sentEmail?.subject, original.subject);

    const applicationRow = get<{ payload_json: string }>(
      "SELECT payload_json FROM applications WHERE id = ? AND status = ?",
      [original.id, "sent"],
    );
    const recorded = JSON.parse(applicationRow?.payload_json ?? "{}") as {
      application?: JobApplicationMessage;
    };
    assertEquals(recorded.application?.coverLetter, editedBody);
  } finally {
    if (previous === undefined) Deno.env.delete("REQUIRE_TELEGRAM_APPROVAL");
    else Deno.env.set("REQUIRE_TELEGRAM_APPROVAL", previous);
    closeDatabase();
  }
});

Deno.test("rejection or approval timeout does not send or record sent email", async () => {
  await database();
  const previous = Deno.env.get("REQUIRE_TELEGRAM_APPROVAL");
  Deno.env.set("REQUIRE_TELEGRAM_APPROVAL", "true");

  try {
    let sendCalled = false;
    const mailer = {
      sendApplication: async () => {
        sendCalled = true;
        return {};
      },
    } as unknown as SMTPMailer;

    const outcome = await processSQSMessage(
      message(application()),
      sqs(),
      mailer,
      async () => null,
    );

    assertEquals(outcome, "delete");
    assertEquals(sendCalled, false);
    const sentCount = get<{ count: number }>(
      "SELECT COUNT(*) AS count FROM sent_emails",
    );
    assertEquals(Number(sentCount?.count ?? 0), 0);
    const rejected = get<{ status: string }>(
      "SELECT status FROM applications WHERE id = ? ORDER BY updated_at DESC LIMIT 1",
      ["application-1"],
    );
    assertEquals(rejected?.status, "rejected_or_approval_timeout");
  } finally {
    if (previous === undefined) Deno.env.delete("REQUIRE_TELEGRAM_APPROVAL");
    else Deno.env.set("REQUIRE_TELEGRAM_APPROVAL", previous);
    closeDatabase();
  }
});

Deno.test("approval extends SQS visibility beyond the approval timeout", async () => {
  await database();
  const previous = Deno.env.get("REQUIRE_TELEGRAM_APPROVAL");
  const previousTimeout = Deno.env.get("APPROVAL_TIMEOUT_MINUTES");
  const previousVisibility = Deno.env.get("SQS_VISIBILITY_TIMEOUT");
  Deno.env.set("REQUIRE_TELEGRAM_APPROVAL", "true");
  Deno.env.set("APPROVAL_TIMEOUT_MINUTES", "60");
  Deno.env.set("SQS_VISIBILITY_TIMEOUT", "600");

  try {
    const visibilitySeconds: number[] = [];
    const capturingSqs = {
      changeMessageVisibility: async (
        _message: SQSMessage,
        seconds: number,
      ) => {
        visibilitySeconds.push(seconds);
      },
    } as unknown as SQSService;
    const mailer = {
      sendApplication: async () => ({}),
    } as unknown as SMTPMailer;

    const outcome = await processSQSMessage(
      message(application()),
      capturingSqs,
      mailer,
      async (approvalDraft) => approvalDraft,
    );

    assertEquals(outcome, "delete");
    // 60 min approval wait + 300s margin must outlive the 600s default
    // visibility timeout, otherwise the message reappears while waiting.
    assertEquals(visibilitySeconds, [60 * 60 + 300]);
  } finally {
    if (previous === undefined) Deno.env.delete("REQUIRE_TELEGRAM_APPROVAL");
    else Deno.env.set("REQUIRE_TELEGRAM_APPROVAL", previous);
    if (previousTimeout === undefined) {
      Deno.env.delete("APPROVAL_TIMEOUT_MINUTES");
    } else Deno.env.set("APPROVAL_TIMEOUT_MINUTES", previousTimeout);
    if (previousVisibility === undefined) {
      Deno.env.delete("SQS_VISIBILITY_TIMEOUT");
    } else Deno.env.set("SQS_VISIBILITY_TIMEOUT", previousVisibility);
    closeDatabase();
  }
});

Deno.test("approval disabled sends original application", async () => {
  await database();
  const previous = Deno.env.get("REQUIRE_TELEGRAM_APPROVAL");
  Deno.env.set("REQUIRE_TELEGRAM_APPROVAL", "false");

  try {
    const sentApplications: JobApplicationMessage[] = [];
    const mailer = {
      sendApplication: async (app: JobApplicationMessage) => {
        sentApplications.push(app);
        return {};
      },
    } as unknown as SMTPMailer;

    await processSQSMessage(message(application()), sqs(), mailer, async () => {
      throw new Error("approval should not be requested");
    });

    const sentApplication = sentApplications[0];
    assertEquals(sentApplication?.coverLetter, "Original body");
    assertEquals(sentApplication?.subject, "Application - Software Engineer");
    assertEquals(sentApplication?.contactEmail, "hr@company.com");
    assertEquals(sentApplication?.recipientEmail, "hr@company.com");
  } finally {
    if (previous === undefined) Deno.env.delete("REQUIRE_TELEGRAM_APPROVAL");
    else Deno.env.set("REQUIRE_TELEGRAM_APPROVAL", previous);
    closeDatabase();
  }
});
