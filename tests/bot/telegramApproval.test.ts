import { assert, assertStringIncludes } from "jsr:@std/assert";
import { formatApplicationForApproval } from "../../src/bot/telegram.ts";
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
