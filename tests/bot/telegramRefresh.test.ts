import { assert, assertEquals, assertStringIncludes } from "jsr:@std/assert";
import {
  buildRefreshReply,
  shouldForceProfileReload,
} from "../../src/bot/telegram.ts";
import type {
  CvPdfToMarkdownResult,
  CvPdfToMarkdownStatus,
} from "../../src/services/profile/CvPdfToMarkdown.ts";
import type { CandidateProfile } from "../../src/services/profile/ProfileExtractor.ts";

/** Filled arrays keep `formatProfile` happy and make profile rendering assertable. */
function sampleProfile(): CandidateProfile {
  return {
    name: "Ana",
    targetPositions: ["Dev"],
    seniority: "Senior",
    stackSkills: ["Deno"],
    languages: ["Portuguese"],
    preferredLocations: ["Remote"],
    professionalSummary: "Backend developer",
    searchKeywords: ["Deno"],
  };
}

function refreshResult(
  status: CvPdfToMarkdownStatus,
  error?: string,
): CvPdfToMarkdownResult {
  return {
    status,
    outputPath: "/tmp/cv.md",
    ...(error === undefined ? {} : { error }),
  };
}

// Objective: a successful rebuild is confirmed and the current profile is shown.
Deno.test("refresh reply confirms a converted rebuild and renders the profile", () => {
  // Arrange
  const profile = sampleProfile();
  const result = refreshResult("converted");

  // Act
  const reply = buildRefreshReply(result, profile);

  // Assert
  assert(reply.startsWith("✅ CV recriado a partir de cv.pdf."));
  assertStringIncludes(reply, "Perfil extraído do CV");
  assertStringIncludes(reply, "Dev");
  assertStringIncludes(reply, "Deno");
  assertStringIncludes(reply, "Backend developer");
});

// Objective: a missing PDF warns the user, keeps cv.md and still shows the profile.
Deno.test("refresh reply warns when the PDF is missing", () => {
  // Arrange
  const profile = sampleProfile();
  const result = refreshResult("pdf_missing");

  // Act
  const reply = buildRefreshReply(result, profile);

  // Assert
  assert(
    reply.startsWith("⚠️ PDF (cv.pdf) não encontrado."),
    "missing PDF must be reported as a warning, not an error",
  );
  assertStringIncludes(reply, "O cv.md foi mantido como estava.");
  assertStringIncludes(reply, "Perfil extraído do CV");
});

// Objective: a directory at the PDF path is reported like a missing PDF.
Deno.test("refresh reply warns when the PDF path is not a file", () => {
  // Arrange
  const profile = sampleProfile();
  const result = refreshResult("pdf_not_file");

  // Act
  const reply = buildRefreshReply(result, profile);

  // Assert
  assert(reply.startsWith("⚠️ PDF (cv.pdf) não encontrado."));
  assertStringIncludes(reply, "O cv.md foi mantido como estava.");
  assertStringIncludes(reply, "Deno");
});

// Objective: a scanned PDF (no extractable text) warns without claiming success.
Deno.test("refresh reply warns when no text could be extracted", () => {
  // Arrange
  const profile = sampleProfile();
  const result = refreshResult("no_text");

  // Act
  const reply = buildRefreshReply(result, profile);

  // Assert
  assert(reply.startsWith("⚠️ Nenhum texto pôde ser extraído do PDF."));
  assertStringIncludes(reply, "O cv.md foi mantido como estava.");
  assertStringIncludes(reply, "Perfil extraído do CV");
});

// Objective: failures expose the extraction error and reassure that cv.md survived.
Deno.test("refresh reply reports the extraction failure message", () => {
  // Arrange
  const profile = sampleProfile();
  const result = refreshResult("failed", "PDF corrompido");

  // Act
  const reply = buildRefreshReply(result, profile);

  // Assert
  assert(reply.startsWith("❌ Falha ao recriar o CV a partir do PDF:"));
  assertStringIncludes(reply, "PDF corrompido");
  assertStringIncludes(reply, "O cv.md anterior foi mantido.");
  assertStringIncludes(reply, "Perfil extraído do CV");
});

// Objective: a failed result without an error detail still gives a usable message.
Deno.test("refresh reply falls back to a generic error when detail is missing", () => {
  // Arrange
  const profile = sampleProfile();
  const result = refreshResult("failed");

  // Act
  const reply = buildRefreshReply(result, profile);

  // Assert
  assert(reply.startsWith("❌ Falha ao recriar o CV a partir do PDF:"));
  assertStringIncludes(reply, "erro desconhecido");
});

// Objective: exhaustive status handling keeps the legacy startup status readable.
Deno.test("refresh reply handles md_not_empty without crashing", () => {
  // Arrange
  const profile = sampleProfile();
  const result = refreshResult("md_not_empty");

  // Act
  const reply = buildRefreshReply(result, profile);

  // Assert
  assert(reply.startsWith("ℹ️ O cv.md já possuía conteúdo e foi mantido."));
  assertStringIncludes(reply, "Perfil extraído do CV");
});

// Objective: when no rebuild callback is wired, the reply explains it only re-read cv.md.
Deno.test("refresh reply without a rebuild result announces a cv.md-only reload", () => {
  // Arrange
  const profile = sampleProfile();

  // Act
  const reply = buildRefreshReply(null, profile);

  // Assert
  assert(reply.startsWith("Reextraindo perfil a partir de cv.md..."));
  assertStringIncludes(reply, "Perfil extraído do CV");
  assertStringIncludes(reply, "Deno");
});

// Objective: an unavailable ProfileExtractor must not attempt to render a profile.
Deno.test("refresh reply reports an unavailable ProfileExtractor", () => {
  // Arrange
  const result = refreshResult("converted");

  // Act
  const reply = buildRefreshReply(result, null);

  // Assert
  assert(
    reply ===
      "❌ ProfileExtractor não disponível. Não foi possível reextrair o perfil.",
  );
  assert(
    !reply.includes("Perfil extraído do CV"),
    "no profile section must be rendered when the profile is null",
  );
});

// Objective: only a successful PDF→Markdown rebuild may bypass the SHA-256 CV cache.
Deno.test("shouldForceProfileReload returns true for a converted rebuild", () => {
  // Arrange
  const result: CvPdfToMarkdownResult = {
    status: "converted",
    outputPath: "x",
  };

  // Act
  const force = shouldForceProfileReload(result);

  // Assert
  assertEquals(force, true);
});

// Objective: without a rebuild callback there is nothing to force, so the cache is kept.
Deno.test("shouldForceProfileReload returns false for a null result", () => {
  // Arrange
  const result = null;

  // Act
  const force = shouldForceProfileReload(result);

  // Assert
  assertEquals(force, false);
});

// Objective: every failure status keeps cv.md and must reload normally (cache allowed).
Deno.test("shouldForceProfileReload returns false for every failure status", () => {
  // Arrange
  const failureStatuses: CvPdfToMarkdownStatus[] = [
    "pdf_missing",
    "pdf_not_file",
    "no_text",
    "failed",
    "md_not_empty",
  ];

  // Act
  const outcomes = failureStatuses.map((status) => ({
    status,
    force: shouldForceProfileReload(refreshResult(status)),
  }));

  // Assert
  for (const { status, force } of outcomes) {
    assertEquals(force, false, `${status} must not force a profile reload`);
  }
});
