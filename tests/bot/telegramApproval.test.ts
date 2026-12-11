import { assert, assertEquals, assertStringIncludes } from "jsr:@std/assert";
import { InlineKeyboard } from "npm:grammy";
import {
  formatApplicationForApproval,
  sendTelegramMessage,
} from "../../src/bot/telegram.ts";
import type { JobApplicationMessage } from "../../src/services/queue/SQSService.ts";

function application(
  coverLetter = "Original body",
  overrides: Partial<JobApplicationMessage> = {},
): JobApplicationMessage {
  return {
    type: "job_application",
    id: "application-1",
    jobId: "job-1",
    job: {
      id: "job-1",
      source: "test",
      title: "Software Engineer",
      company: "Example",
      description: "Build useful software.",
      url: "https://example.com/jobs/1",
    },
    contactEmail: "hr@example.com",
    recipientEmail: "hr@example.com",
    subject: "Application - Software Engineer",
    coverLetter,
    coverLetterLanguage: "English",
    jobLanguage: "en",
    matchScore: 90,
    createdAt: "2026-12-10T12:00:00.000Z",
    ...overrides,
  };
}

Deno.test("approval preview contains the complete letter and editing instructions", () => {
  const letter = `First line\n\n${"x".repeat(3_000)}\nLast line`;
  const rendered = formatApplicationForApproval(application(letter));

  assertStringIncludes(rendered, letter);
  assert(!rendered.includes("…"), "letter preview must not truncate content");
  assertStringIncludes(rendered, "✏️ Editar substitui somente o corpo");
  assertStringIncludes(rendered, "nada é enviado antes da confirmação");
});

Deno.test("approval preview shows the CV variant for the job language", () => {
  const portuguese = formatApplicationForApproval(
    application("Carta em português", {
      coverLetterLanguage: "Portuguese",
      jobLanguage: "pt-br",
      subject: "Candidatura - Software Engineer",
    }),
  );
  assertStringIncludes(portuguese, "CV_PTBR.pdf");
  assertStringIncludes(portuguese, "enviado como cv.pdf");

  const english = formatApplicationForApproval(application());
  assertStringIncludes(english, "CV_EN.pdf");
});

Deno.test("approval preview shows the company name (or fallback)", () => {
  const rendered = formatApplicationForApproval(application());
  assertStringIncludes(rendered, "Empresa: Example");

  const noCompany = formatApplicationForApproval(
    application("body", {
      job: { ...application().job, company: undefined },
    }),
  );
  assertStringIncludes(noCompany, "Empresa: não informada");
});

Deno.test("approval broadcast reports 0 deliveries when the bot is not running", async () => {
  // requestTelegramApproval relies on this count: with 0 deliveries it
  // settles immediately instead of waiting for a click on a prompt that
  // never arrived. No bot is started in tests, so delivery must be 0.
  const delivered = await sendTelegramMessage(
    "approval prompt",
    new InlineKeyboard().text("✅ Aprovar e enviar", "approve:debug-token"),
  );
  assertEquals(delivered, 0);
});
