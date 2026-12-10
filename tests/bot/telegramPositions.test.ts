import { assert, assertEquals, assertStringIncludes } from "jsr:@std/assert";
import {
  findPositionArea,
  formatPositionJob,
  POSITIONS_AREAS,
  POSITIONS_PAGE_SIZE,
  positionsPage,
} from "../../src/bot/telegram.ts";
import type { ScoredJob } from "../../src/jobs/dailyRoutine.ts";

function sampleJob(index: number): ScoredJob {
  return {
    job: {
      id: `job-${index}`,
      source: "gupy",
      title: `Vaga ${index}`,
      company: "Empresa X",
      description: `Descrição da vaga ${index}`,
      url: `https://example.com/jobs/${index}`,
      remote: true,
    },
    evaluation: {
      matchScore: 90,
      shouldApply: true,
      matchReasons: ["skill A", "skill B", "skill C"],
      concerns: [],
      missingRequirements: [],
      seniorityMatch: true,
      locationMatch: true,
      jobLanguage: "pt",
      coverLetterLanguage: "Portuguese",
    },
  };
}

function sampleJobs(count: number): ScoredJob[] {
  return Array.from({ length: count }, (_, i) => sampleJob(i + 1));
}

// Objective: the first page holds exactly one page of 5 jobs.
Deno.test("positionsPage returns the first 5 jobs with hasNext", () => {
  // Arrange
  const jobs = sampleJobs(12);

  // Act
  const page = positionsPage(jobs, 0);

  // Assert
  assertEquals(page.items.length, POSITIONS_PAGE_SIZE);
  assertEquals(page.items[0].job.title, "Vaga 1");
  assertEquals(page.pageNumber, 1);
  assertEquals(page.totalPages, 3);
  assertEquals(page.hasNext, true);
});

// Objective: advancing the offset moves to the next page.
Deno.test("positionsPage returns the second page at offset 5", () => {
  // Arrange
  const jobs = sampleJobs(12);

  // Act
  const page = positionsPage(jobs, POSITIONS_PAGE_SIZE);

  // Assert
  assertEquals(page.items[0].job.title, "Vaga 6");
  assertEquals(page.pageNumber, 2);
  assertEquals(page.hasNext, true);
});

// Objective: the last page has no next page.
Deno.test("positionsPage marks the last page as having no next", () => {
  // Arrange
  const jobs = sampleJobs(12);

  // Act
  const page = positionsPage(jobs, 10);

  // Assert
  assertEquals(page.items.length, 2);
  assertEquals(page.pageNumber, 3);
  assertEquals(page.hasNext, false);
});

// Objective: empty results and negative offsets stay safe.
Deno.test("positionsPage handles empty jobs and negative offset", () => {
  // Arrange & Act & Assert
  assertEquals(positionsPage([], 0).items.length, 0);
  assertEquals(positionsPage([], 0).totalPages, 1);
  assertEquals(positionsPage(sampleJobs(3), -1).offset, 0);
});

// Objective: a job message carries title, link, score and description.
Deno.test("formatPositionJob includes title, link, score and description", () => {
  // Arrange
  const item = sampleJob(1);

  // Act
  const text = formatPositionJob(item, 1);

  // Assert
  assertStringIncludes(text, "1. Vaga 1 — Empresa X");
  assertStringIncludes(text, "Compatibilidade: 90/100");
  assertStringIncludes(text, "Link: https://example.com/jobs/1");
  assertStringIncludes(text, "Descrição: Descrição da vaga 1");
  assertStringIncludes(text, "Por quê: skill A; skill B");
});

// Objective: recruiter e-mail is shown only when present.
Deno.test("formatPositionJob shows recruiter e-mail only when present", () => {
  // Arrange
  const withEmail = sampleJob(1);
  withEmail.job.contactEmail = "rh@empresa.com";
  const withoutEmail = sampleJob(2);

  // Act & Assert
  assertStringIncludes(
    formatPositionJob(withEmail, 1),
    "E-mail do recrutador: rh@empresa.com",
  );
  assert(!formatPositionJob(withoutEmail, 1).includes("E-mail do recrutador"));
});

// Objective: HTML is stripped and long descriptions are truncated.
Deno.test("formatPositionJob strips HTML and truncates the description", () => {
  // Arrange
  const item = sampleJob(1);
  item.job.description = `<p>${"a".repeat(600)}</p>`;

  // Act
  const text = formatPositionJob(item, 1);

  // Assert
  assert(!text.includes("<p>"));
  assertStringIncludes(text, "…");
  assert(text.length < 700);
});

// Objective: known area slugs resolve and unknown slugs return undefined.
Deno.test("findPositionArea resolves known slugs and rejects unknown ones", () => {
  // Arrange & Act & Assert
  assertEquals(findPositionArea("financeiro")?.slug, "financeiro");
  assertStringIncludes(
    findPositionArea("financeiro")?.query ?? "",
    "financeiro",
  );
  assertEquals(findPositionArea("area-inexistente"), undefined);
});

// Objective: every area callback fits Telegram's 64-byte callback_data limit.
Deno.test("position area callback data fits the 64-byte limit", () => {
  // Arrange & Act & Assert
  for (const area of POSITIONS_AREAS) {
    assert(`pos_area:${area.slug}`.length <= 64, area.slug);
  }
});
