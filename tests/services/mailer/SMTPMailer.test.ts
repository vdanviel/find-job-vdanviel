import { assertEquals, assertRejects } from "jsr:@std/assert";
import {
  cvAttachmentCandidates,
  cvVariantForApplication,
  getSMTPTransportOptions,
  MissingCVAttachmentError,
  resolveCvAttachmentPath,
} from "../../../src/services/mailer/SMTPMailer.ts";

const keys = [
  "SMTP_HOST",
  "SMTP_PORT",
  "SMTP_SECURE",
  "SMTP_REQUIRE_TLS",
  "SMTP_AUTH",
  "SMTP_USER",
  "SMTP_PASS",
  "CV_PDF_PATH",
  "CV_PDF_PATH_PTBR",
  "CV_PDF_PATH_EN",
];

function resetSMTPEnv(): void {
  for (const key of keys) Deno.env.delete(key);
}

Deno.test("SMTP transport uses arbitrary ports and auto TLS defaults", () => {
  resetSMTPEnv();
  Deno.env.set("SMTP_HOST", "smtp.example.com");
  Deno.env.set("SMTP_PORT", "2525");
  const options = getSMTPTransportOptions();
  assertEquals(options.host, "smtp.example.com");
  assertEquals(options.port, 2525);
  assertEquals(options.secure, false);
  assertEquals(options.requireTLS, false);
});

Deno.test("SMTP transport auto TLS for 465 and STARTTLS for 587", () => {
  resetSMTPEnv();
  Deno.env.set("SMTP_HOST", "smtp.example.com");

  Deno.env.set("SMTP_PORT", "465");
  let options = getSMTPTransportOptions();
  assertEquals(options.secure, true);
  assertEquals(options.requireTLS, false);

  Deno.env.set("SMTP_PORT", "587");
  options = getSMTPTransportOptions();
  assertEquals(options.secure, false);
  assertEquals(options.requireTLS, true);
});

Deno.test("SMTP transport honors explicit TLS overrides", () => {
  resetSMTPEnv();
  Deno.env.set("SMTP_PORT", "587");
  Deno.env.set("SMTP_SECURE", "true");
  Deno.env.set("SMTP_REQUIRE_TLS", "false");
  const options = getSMTPTransportOptions();
  assertEquals(options.secure, true);
  assertEquals(options.requireTLS, false);
});

Deno.test("SMTP auth is optional and From addressing is independent", () => {
  resetSMTPEnv();
  Deno.env.set("SMTP_AUTH", "false");
  const options = getSMTPTransportOptions();
  assertEquals(options.auth, undefined);
});

Deno.test("Gmail App Password spaces are stripped only for smtp.gmail.com", () => {
  resetSMTPEnv();
  Deno.env.set("SMTP_HOST", "smtp.gmail.com");
  Deno.env.set("SMTP_AUTH", "true");
  Deno.env.set("SMTP_USER", "user@gmail.com");
  Deno.env.set("SMTP_PASS", "xxxx xxxx xxxx xxxx");
  const gmail = getSMTPTransportOptions();
  assertEquals(gmail.auth?.pass, "xxxxxxxxxxxxxxxx");

  Deno.env.set("SMTP_HOST", "smtp.example.com");
  const generic = getSMTPTransportOptions();
  assertEquals(generic.auth?.pass, "xxxx xxxx xxxx xxxx");
});

Deno.test("CV variant follows job language: pt -> PTBR, others -> EN", () => {
  resetSMTPEnv();
  assertEquals(
    cvVariantForApplication({
      jobLanguage: "pt-br",
      coverLetterLanguage: "Portuguese",
    }),
    "ptbr",
  );
  assertEquals(
    cvVariantForApplication({
      jobLanguage: "pt",
      coverLetterLanguage: "English",
    }),
    "ptbr",
  );
  for (const jobLanguage of ["en", "es", "fr", "de", "unknown"]) {
    assertEquals(
      cvVariantForApplication({ jobLanguage, coverLetterLanguage: "English" }),
      "en",
      jobLanguage,
    );
  }
  // Legacy messages without a job language still resolve via the letter.
  assertEquals(
    cvVariantForApplication({
      jobLanguage: undefined,
      coverLetterLanguage: "Portuguese",
    }),
    "ptbr",
  );
});

Deno.test("CV attachment candidates prefer the job-language variant", () => {
  resetSMTPEnv();
  Deno.env.set("CV_PDF_PATH_PTBR", "/cv/CV_PTBR.pdf");
  Deno.env.set("CV_PDF_PATH_EN", "/cv/CV_EN.pdf");
  Deno.env.set("CV_PDF_PATH", "/cv/legacy.pdf");
  assertEquals(
    cvAttachmentCandidates({
      jobLanguage: "pt",
      coverLetterLanguage: "Portuguese",
    }),
    ["/cv/CV_PTBR.pdf", "/cv/CV_EN.pdf", "/cv/legacy.pdf"],
  );
  assertEquals(
    cvAttachmentCandidates({
      jobLanguage: "en",
      coverLetterLanguage: "English",
    }),
    ["/cv/CV_EN.pdf", "/cv/CV_PTBR.pdf", "/cv/legacy.pdf"],
  );
});

Deno.test("resolveCvAttachmentPath picks preferred variant, else falls back", async () => {
  resetSMTPEnv();
  const dir = await Deno.makeTempDir();
  try {
    const ptPath = `${dir}/CV_PTBR.pdf`;
    const enPath = `${dir}/CV_EN.pdf`;
    const legacyPath = `${dir}/cv.pdf`;
    Deno.env.set("CV_PDF_PATH_PTBR", ptPath);
    Deno.env.set("CV_PDF_PATH_EN", enPath);
    Deno.env.set("CV_PDF_PATH", legacyPath);

    const ptJob = { jobLanguage: "pt-br", coverLetterLanguage: "Portuguese" };
    const enJob = { jobLanguage: "en", coverLetterLanguage: "English" };

    // Only the EN variant exists: a PT job falls back to the other CV.
    await Deno.writeTextFile(enPath, "%PDF-fake");
    assertEquals(await resolveCvAttachmentPath(ptJob), enPath);
    assertEquals(await resolveCvAttachmentPath(enJob), enPath);

    // Preferred variant present again wins over the fallback.
    await Deno.writeTextFile(ptPath, "%PDF-fake");
    assertEquals(await resolveCvAttachmentPath(ptJob), ptPath);

    // Nothing exists: explicit error naming the preferred path.
    Deno.env.set("CV_PDF_PATH_PTBR", `${dir}/missing-pt.pdf`);
    Deno.env.set("CV_PDF_PATH_EN", `${dir}/missing-en.pdf`);
    Deno.env.set("CV_PDF_PATH", `${dir}/missing-legacy.pdf`);
    const error = await assertRejects(
      () => resolveCvAttachmentPath(ptJob),
      MissingCVAttachmentError,
      "missing-pt.pdf",
    );
    assertEquals(error.path, `${dir}/missing-pt.pdf`);
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test("SMTP pooling remains conservative", () => {
  resetSMTPEnv();
  const options = getSMTPTransportOptions();
  assertEquals(options.pool, true);
  assertEquals(options.maxConnections, 1);
  assertEquals(options.maxMessages, 20);
});
