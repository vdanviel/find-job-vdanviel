import {
  assert,
  assertEquals,
  assertRejects,
  assertStringIncludes,
} from "jsr:@std/assert";
import { GrammyError, HttpError } from "npm:grammy";
import {
  describeTelegramError,
  findPositionArea,
  formatPositionJob,
  isFatalTelegramError,
  isRetryableTelegramError,
  POSITIONS_AREAS,
  POSITIONS_PAGE_SIZE,
  positionsPage,
  retryTelegramSend,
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

// Objective: the specific posting URL wins over a generic board applyUrl.
Deno.test("formatPositionJob prefers the specific posting url over applyUrl", () => {
  // Arrange
  const item = sampleJob(1);
  item.job.applyUrl = "https://boards.example.com/company/apply";

  // Act
  const text = formatPositionJob(item, 1);

  // Assert
  assertStringIncludes(text, "Link: https://example.com/jobs/1");
  assertEquals(text.includes("boards.example.com"), false);
});

// Objective: a job message shows the posting date, or "não informada" when missing/invalid.
Deno.test("formatPositionJob shows posted date or não informada", () => {
  // Arrange
  const dated = sampleJob(1);
  dated.job.postedAt = "2026-12-10T15:04:05.000Z";
  const undated = sampleJob(2);
  const invalid = sampleJob(3);
  invalid.job.postedAt = "not-a-date";

  // Assert
  assertStringIncludes(formatPositionJob(dated, 1), "Publicada: 10/12/2026");
  assertStringIncludes(
    formatPositionJob(undated, 2),
    "Publicada: não informada",
  );
  assertStringIncludes(
    formatPositionJob(invalid, 3),
    "Publicada: não informada",
  );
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

function httpError(): HttpError {
  return new HttpError(
    "Network request for 'sendMessage' failed!",
    new Error("socket hang up"),
  );
}

function grammyError(errorCode: number, description = "test failure") {
  return new GrammyError(
    `Call to 'sendMessage' failed! (${errorCode}: ${description})`,
    { ok: false, error_code: errorCode, description },
    "sendMessage",
    {},
  );
}

// Objective: transient network and server errors are classified retryable.
Deno.test("isRetryableTelegramError accepts HttpError, 429 and 5xx", () => {
  // Arrange & Act & Assert
  assert(isRetryableTelegramError(httpError()));
  assert(isRetryableTelegramError(grammyError(429, "Too Many Requests")));
  assert(isRetryableTelegramError(grammyError(500, "Internal Server Error")));
  assert(isRetryableTelegramError(grammyError(502, "Bad Gateway")));
});

// Objective: per-chat and unknown errors are not classified retryable.
Deno.test("isRetryableTelegramError rejects 400, 403 and generic errors", () => {
  // Arrange & Act & Assert
  assert(!isRetryableTelegramError(grammyError(400, "Bad Request")));
  assert(!isRetryableTelegramError(grammyError(403, "Forbidden")));
  assert(!isRetryableTelegramError(new Error("boom")));
});

// Objective: only 401/409 (broken bot configuration) are fatal.
Deno.test("isFatalTelegramError accepts only 401 and 409", () => {
  // Arrange & Act & Assert
  assert(isFatalTelegramError(grammyError(401, "Unauthorized")));
  assert(isFatalTelegramError(grammyError(409, "Conflict")));
  assert(!isFatalTelegramError(grammyError(403, "Forbidden")));
  assert(!isFatalTelegramError(httpError()));
});

// Objective: HttpError descriptions never leak the bot token from the cause.
Deno.test("describeTelegramError redacts HttpError causes with the token", () => {
  // Arrange
  const secretUrl =
    "request to https://api.telegram.org/bot123456:SECRET/sendMessage failed, reason: socket hang up";
  const error = new HttpError(
    "Network request for 'sendMessage' failed!",
    new Error(secretUrl),
  );

  // Act
  const description = describeTelegramError(error);

  // Assert
  assertStringIncludes(
    description,
    "Network request for 'sendMessage' failed!",
  );
  assert(!description.includes("SECRET"));
  assert(!description.includes("api.telegram.org"));
});

// Objective: a transient failure is retried and then succeeds.
Deno.test("retryTelegramSend succeeds after one transient failure", async () => {
  // Arrange
  const sleeps: number[] = [];
  let attempts = 0;
  const operation = async (): Promise<string> => {
    attempts++;
    if (attempts === 1) throw httpError();
    return "ok";
  };

  // Act
  const result = await retryTelegramSend(operation, {
    sleep: (ms) => {
      sleeps.push(ms);
      return Promise.resolve();
    },
  });

  // Assert
  assertEquals(result, "ok");
  assertEquals(attempts, 2);
  assertEquals(sleeps, [500]);
});

// Objective: a non-retryable failure is thrown immediately, without retry.
Deno.test("retryTelegramSend does not retry non-retryable errors", async () => {
  // Arrange
  const sleeps: number[] = [];
  let attempts = 0;
  const operation = async (): Promise<string> => {
    attempts++;
    throw grammyError(403, "Forbidden: bot was blocked");
  };

  // Act & Assert
  await assertRejects(
    () =>
      retryTelegramSend(operation, {
        sleep: (ms) => {
          sleeps.push(ms);
          return Promise.resolve();
        },
      }),
    GrammyError,
  );
  assertEquals(attempts, 1);
  assertEquals(sleeps, []);
});

// Objective: persistent transient failures exhaust the bounded retries.
Deno.test("retryTelegramSend gives up after maxRetries with backoff", async () => {
  // Arrange
  const sleeps: number[] = [];
  let attempts = 0;
  const operation = async (): Promise<string> => {
    attempts++;
    throw httpError();
  };

  // Act & Assert
  await assertRejects(
    () =>
      retryTelegramSend(operation, {
        maxRetries: 2,
        baseDelayMs: 100,
        sleep: (ms) => {
          sleeps.push(ms);
          return Promise.resolve();
        },
      }),
    HttpError,
  );
  assertEquals(attempts, 3);
  assertEquals(sleeps, [100, 200]);
});
