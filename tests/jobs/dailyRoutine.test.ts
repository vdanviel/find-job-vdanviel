import { assert, assertEquals, assertStringIncludes } from "jsr:@std/assert";
import {
  closeDatabase,
  hasSeenJob,
  initDatabase,
} from "../../src/db/database.ts";
import {
  buildSubject,
  evaluateJobAdherence,
  generateCoverLetter,
  inferJobLanguage,
  languageName,
  runDailyRoutine,
  sanitizeEvaluation,
  searchCompatibleJobs,
} from "../../src/jobs/dailyRoutine.ts";
import type {
  JobApplicationMessage,
  SQSService,
} from "../../src/services/queue/SQSService.ts";
import type {
  ChatMessage,
  LLMProvider,
  LLMRequestOptions,
} from "../../src/services/llm/LLMProvider.ts";
import {
  clearScraperCache,
  ScraperManager,
} from "../../src/scrapers/ScraperManager.ts";
import { jobMatchesQueryTerms } from "../../src/scrapers/queryFilter.ts";
import type { JobPosting, Scraper } from "../../src/scrapers/types.ts";
import {
  type CandidateProfile,
  emptyCandidateProfile,
  type ProfileExtractor,
} from "../../src/services/profile/ProfileExtractor.ts";

const fallback = {
  matchScore: 50,
  shouldApply: false,
  matchReasons: [],
  concerns: [],
  missingRequirements: [],
  seniorityMatch: false,
  locationMatch: false,
  jobLanguage: "en",
  coverLetterLanguage: "English",
};

Deno.test("sanitizes and clamps LLM evaluation", () => {
  const evaluation = sanitizeEvaluation(
    {
      matchScore: 140,
      shouldApply: false,
      matchReasons: ["TypeScript"],
      concerns: [],
      missingRequirements: [],
      seniorityMatch: true,
      locationMatch: true,
      jobLanguage: "pt",
      coverLetterLanguage: "Portuguese",
    },
    fallback,
    70,
  );
  assertEquals(evaluation.matchScore, 100);
  // Threshold is the single gate: clamped score 100 >= 70 passes even
  // though the LLM said shouldApply=false.
  assertEquals(evaluation.shouldApply, true);
  assertEquals(evaluation.jobLanguage, "pt");
  assertEquals(evaluation.coverLetterLanguage, "Portuguese");
});

Deno.test("applies match threshold", () => {
  const evaluation = sanitizeEvaluation(
    { matchScore: 69, shouldApply: true },
    fallback,
    70,
  );
  assertEquals(evaluation.shouldApply, false);
});

Deno.test("score at the threshold passes regardless of LLM shouldApply", () => {
  // MIN_MATCH_SCORE=10 configuration: 10 passes even when the LLM advises
  // against applying; the human decides on Telegram approval.
  const atThreshold = sanitizeEvaluation(
    { matchScore: 10, shouldApply: false },
    fallback,
    10,
  );
  assertEquals(atThreshold.shouldApply, true);

  const belowThreshold = sanitizeEvaluation(
    { matchScore: 9, shouldApply: true },
    fallback,
    10,
  );
  assertEquals(belowThreshold.shouldApply, false);
});

Deno.test("infers job language and target language", () => {
  assertEquals(
    inferJobLanguage({
      id: "1",
      source: "x",
      title: "Vaga",
      description: "Requisitos e experiência",
      url: "x",
    }),
    "pt",
  );
  assertEquals(
    inferJobLanguage({
      id: "1",
      source: "x",
      title: "Developer",
      description: "Requirements and experience",
      url: "x",
    }),
    "en",
  );
  assertEquals(languageName("pt-br"), "Portuguese");
  assertEquals(languageName("en"), "English");
});

// Objective: email subject is "<job title> - <candidate name>", with the
// name taken from the CV-derived profile; no name means title only.
Deno.test("buildSubject formats '<title> - <profile.name>'", () => {
  const job: JobPosting = {
    id: "job-subject",
    source: "fake",
    title: "Backend Developer",
    company: "Example Co",
    description: "role",
    url: "https://example.com/jobs/subject",
  };

  assertEquals(
    buildSubject(job, { ...emptyCandidateProfile, name: "Ada Lovelace" }),
    "Backend Developer - Ada Lovelace",
  );
  assertEquals(buildSubject(job, emptyCandidateProfile), "Backend Developer");
  assertEquals(
    buildSubject(job, { ...emptyCandidateProfile, name: "  " }),
    "Backend Developer",
  );
});

Deno.test("non-Portuguese jobs normalize the cover letter to English", () => {
  const spanish = sanitizeEvaluation(
    {
      matchScore: 80,
      shouldApply: true,
      jobLanguage: "es",
      coverLetterLanguage: "Spanish",
    },
    fallback,
    70,
  );
  assertEquals(spanish.coverLetterLanguage, "English");

  // The opening's language wins over an inconsistent LLM letter hint.
  const portuguese = sanitizeEvaluation(
    {
      matchScore: 80,
      shouldApply: true,
      jobLanguage: "pt-br",
      coverLetterLanguage: "English",
    },
    fallback,
    70,
  );
  assertEquals(portuguese.coverLetterLanguage, "Portuguese");
});

Deno.test("generateCoverLetter forces pt-BR or English output", async () => {
  const prompts: string[] = [];
  const llm: LLMProvider = {
    chatCompletion: (messages) => {
      prompts.push(messages[0].content);
      return Promise.resolve("letter body");
    },
    generateStructuredJSON: () => Promise.reject(new Error("unused")),
  };
  const job: JobPosting = {
    id: "job-lang",
    source: "fake",
    title: "Developer",
    description: "Build things",
    url: "https://example.com/jobs/lang",
  };

  await generateCoverLetter(llm, emptyCandidateProfile, "cv", job, {
    ...fallback,
    jobLanguage: "es",
    coverLetterLanguage: "Spanish",
  });
  assertStringIncludes(prompts[0], "in English");
  assertEquals(prompts[0].includes("Spanish"), false);

  await generateCoverLetter(llm, emptyCandidateProfile, "cv", job, {
    ...fallback,
    jobLanguage: "pt-br",
    coverLetterLanguage: "English",
  });
  assertStringIncludes(prompts[1], "in Portuguese");
  assertStringIncludes(prompts[1], "Brazilian Portuguese");
});

Deno.test("evaluation retains concerns and missing requirements", () => {
  const evaluation = sanitizeEvaluation(
    {
      matchScore: 80,
      shouldApply: true,
      concerns: ["x"],
      missingRequirements: ["y"],
    },
    fallback,
    70,
  );
  assert(evaluation.concerns.includes("x"));
  assert(evaluation.missingRequirements.includes("y"));
});

const testProfile: CandidateProfile = {
  ...emptyCandidateProfile,
  targetPositions: ["Backend Developer"],
  stackSkills: ["TypeScript", "Node"],
  searchKeywords: ["backend"],
  languages: ["English"],
};

function fakeJob(index: number, postedAt?: string): JobPosting {
  return {
    id: `fake-job-${index}`,
    source: "fake",
    title: `Cook ${index}`,
    company: "Kitchen Co",
    description: "Kitchen cooking food role",
    url: `https://example.com/jobs/${index}`,
    contactEmails: ["hr@example.com"],
    contactEmail: "hr@example.com",
    ...(postedAt ? { postedAt } : {}),
  };
}

function fakeScraperManager(jobs: JobPosting[]): ScraperManager {
  // Each test's stub returns different jobs under the same scraper name;
  // drop cached results so tests can't leak into each other.
  clearScraperCache();
  const scraper: Scraper = {
    name: "fake",
    source: "fake",
    search: () => Promise.resolve(jobs),
  };
  return new ScraperManager([scraper]);
}

// Objective: ignoreMatchFilter returns even low-scored jobs (score < 70).
Deno.test("searchCompatibleJobs returns jobs ignoring filter", async () => {
  // Arrange
  const manager = fakeScraperManager([fakeJob(1)]);

  // Act
  const results = await searchCompatibleJobs(
    testProfile,
    null,
    "",
    10,
    manager,
    {
      ignoreMatchFilter: true,
      skipContactEnrichment: true,
      recordSeen: false,
    },
  );

  // Assert
  assertEquals(results.length, 1);
  assert(results[0].evaluation.matchScore < 70);
});

// Objective: maxEvaluations caps how many scraped jobs are evaluated/returned.
Deno.test("searchCompatibleJobs maxEvaluations caps evaluated jobs", async () => {
  // Arrange
  const manager = fakeScraperManager(
    [fakeJob(1), fakeJob(2), fakeJob(3), fakeJob(4), fakeJob(5)],
  );

  // Act
  const results = await searchCompatibleJobs(
    testProfile,
    null,
    "",
    10,
    manager,
    {
      ignoreMatchFilter: true,
      skipContactEnrichment: true,
      recordSeen: false,
      maxEvaluations: 2,
    },
  );

  // Assert
  assertEquals(results.length, 2);
});

// Objective: an empty query (bare /positions) still returns profile jobs.
Deno.test("searchCompatibleJobs works with an empty query", async () => {
  // Arrange
  const manager = fakeScraperManager([fakeJob(1), fakeJob(2)]);

  // Act
  const results = await searchCompatibleJobs(
    testProfile,
    null,
    "",
    10,
    manager,
    {
      ignoreMatchFilter: true,
      skipContactEnrichment: true,
      recordSeen: false,
    },
  );

  // Assert
  assertEquals(results.length, 2);
});

// Objective: recentFirst returns jobs most recent first even when the
// newest job has the lowest match score.
Deno.test("searchCompatibleJobs recentFirst orders by postedAt descending", async () => {
  // Arrange
  const manager = fakeScraperManager([
    fakeJob(1, "2026-12-01T10:00:00.000Z"), // oldest
    fakeJob(2, "2026-12-10T10:00:00.000Z"), // newest
    fakeJob(3, "2026-12-05T10:00:00.000Z"), // middle
  ]);
  // Evaluation runs most-recent-first, so the newest gets the worst score.
  const llm = fakeLlmSequence([
    { matchScore: 10, shouldApply: false },
    { matchScore: 50, shouldApply: false },
    { matchScore: 90, shouldApply: false },
  ]);

  // Act
  const results = await searchCompatibleJobs(
    testProfile,
    llm,
    "",
    10,
    manager,
    {
      ignoreMatchFilter: true,
      skipContactEnrichment: true,
      recordSeen: false,
      recentFirst: true,
    },
  );

  // Assert
  assertEquals(results.map((result) => result.job.id), [
    "fake-job-2",
    "fake-job-3",
    "fake-job-1",
  ]);
  assertEquals(results.map((result) => result.evaluation.matchScore), [
    10,
    50,
    90,
  ]);
});

// Objective: recentFirst puts undated/invalid jobs last and breaks date
// ties (and undated ties) by match score.
Deno.test("searchCompatibleJobs recentFirst puts undated jobs last, score breaks ties", async () => {
  // Arrange
  const manager = fakeScraperManager([
    { ...fakeJob(3), postedAt: "not-a-date" }, // invalid date
    fakeJob(1, "2026-12-10T10:00:00.000Z"), // tied date, low score
    fakeJob(2, "2026-12-10T10:00:00.000Z"), // tied date, high score
    fakeJob(4), // no date at all
  ]);
  // Evaluation order after the recency pre-sort: fake-job-1, 2, 3, 4.
  const llm = fakeLlmSequence([
    { matchScore: 10, shouldApply: false }, // fake-job-1
    { matchScore: 90, shouldApply: false }, // fake-job-2
    { matchScore: 30, shouldApply: false }, // fake-job-3 (invalid date)
    { matchScore: 80, shouldApply: false }, // fake-job-4 (undated)
  ]);

  // Act
  const results = await searchCompatibleJobs(
    testProfile,
    llm,
    "",
    10,
    manager,
    {
      ignoreMatchFilter: true,
      skipContactEnrichment: true,
      recordSeen: false,
      recentFirst: true,
    },
  );

  // Assert — dated jobs first (score breaks the date tie), undated last
  // (score breaks that tie too), even though undated fake-job-4 (80)
  // outscores dated fake-job-1 (10).
  assertEquals(results.map((result) => result.job.id), [
    "fake-job-2",
    "fake-job-1",
    "fake-job-4",
    "fake-job-3",
  ]);
});

// Objective: recentFirst + maxEvaluations evaluates the most recent jobs,
// not the highest heuristic-scored ones.
Deno.test("searchCompatibleJobs recentFirst caps evaluations to most recent jobs", async () => {
  // Arrange — the oldest job is the only profile match (top heuristic
  // score); the newer ones are irrelevant to the profile.
  const oldestRelevant: JobPosting = {
    ...fakeJob(1, "2026-12-01T10:00:00.000Z"),
    title: "Backend Developer",
    description:
      "Backend role with TypeScript and Node, English communication.",
  };
  const manager = fakeScraperManager([
    oldestRelevant,
    fakeJob(2, "2026-12-10T10:00:00.000Z"), // newest, irrelevant
    fakeJob(3, "2026-12-05T10:00:00.000Z"), // middle, irrelevant
  ]);

  // Act
  const results = await searchCompatibleJobs(
    testProfile,
    fakeLlm(50, true),
    "",
    10,
    manager,
    {
      ignoreMatchFilter: true,
      skipContactEnrichment: true,
      recordSeen: false,
      recentFirst: true,
      maxEvaluations: 2,
    },
  );

  // Assert — the relevant but oldest job is outside the evaluation cap.
  assertEquals(results.map((result) => result.job.id), [
    "fake-job-2",
    "fake-job-3",
  ]);
});

// Objective: without recentFirst, results stay ordered by match score.
Deno.test("searchCompatibleJobs without recentFirst orders by match score", async () => {
  // Arrange
  const manager = fakeScraperManager([
    fakeJob(1, "2026-12-10T10:00:00.000Z"), // newest but low score
    fakeJob(2, "2026-12-01T10:00:00.000Z"), // oldest but high score
  ]);
  const llm = fakeLlmSequence([
    { matchScore: 10, shouldApply: false },
    { matchScore: 90, shouldApply: false },
  ]);

  // Act
  const results = await searchCompatibleJobs(
    testProfile,
    llm,
    "",
    10,
    manager,
    {
      ignoreMatchFilter: true,
      skipContactEnrichment: true,
      recordSeen: false,
    },
  );

  // Assert
  assertEquals(results.map((result) => result.job.id), [
    "fake-job-2",
    "fake-job-1",
  ]);
});

// Objective: literal query matching is accent-insensitive, knows the
// javascript/js alias, and ignores generic listing words in the query.
Deno.test("jobMatchesQueryTerms matches the literal term and js alias", () => {
  const jsJob: JobPosting = {
    ...fakeJob(1),
    title: "Frontend Developer",
    description: "React and JS role",
  };
  const pythonJob: JobPosting = {
    ...fakeJob(2),
    title: "Python Developer",
    description: "Django role",
  };

  assert(jobMatchesQueryTerms(jsJob, "Javascript"));
  assert(jobMatchesQueryTerms(jsJob, "vagas de javascript"));
  assertEquals(jobMatchesQueryTerms(pythonJob, "Javascript"), false);
  assertEquals(jobMatchesQueryTerms(pythonJob, ""), true);
});

// Objective: a term search returns only jobs mentioning the term, even when
// non-matching jobs are more recent.
Deno.test("searchCompatibleJobs with a term returns only matching jobs", async () => {
  // Arrange
  const jsJob: JobPosting = {
    ...fakeJob(11, "2026-12-01T10:00:00.000Z"), // oldest
    title: "Frontend Developer",
    description: "JavaScript and React role",
  };
  const pythonJob: JobPosting = {
    ...fakeJob(12, "2026-12-10T10:00:00.000Z"), // newest
    title: "Python Developer",
    description: "Django role",
  };
  const manager = fakeScraperManager([
    jsJob,
    pythonJob,
    fakeJob(13, "2026-12-05T10:00:00.000Z"),
  ]);

  // Act
  const results = await searchCompatibleJobs(
    testProfile,
    null,
    "Javascript",
    10,
    manager,
    {
      ignoreMatchFilter: true,
      skipContactEnrichment: true,
      recordSeen: false,
      recentFirst: true,
      maxEvaluations: 50,
    },
  );

  // Assert
  assertEquals(results.map((result) => result.job.id), ["fake-job-11"]);
});

// Objective: gated searches return only jobs scoring at or above the
// explicit minMatchScore threshold.
Deno.test("searchCompatibleJobs gated returns only jobs above minMatchScore", async () => {
  // Arrange
  const manager = fakeScraperManager([fakeJob(21), fakeJob(22)]);
  const llm = fakeLlmSequence([
    { matchScore: 20, shouldApply: true },
    { matchScore: 90, shouldApply: true },
  ]);

  // Act
  const results = await searchCompatibleJobs(
    testProfile,
    llm,
    "",
    10,
    manager,
    {
      skipContactEnrichment: true,
      recordSeen: false,
      minMatchScore: 50,
    },
  );

  // Assert
  assertEquals(results.map((result) => result.job.id), ["fake-job-22"]);
  assertEquals(results[0].evaluation.matchScore, 90);
});

// Objective: gated recentFirst searches spend the evaluation cap on the
// most profile-relevant jobs, so a relevant older job is not crowded out
// by newer irrelevant ones (contrast with the browsing cap test above).
Deno.test("searchCompatibleJobs gated recentFirst evaluates most relevant jobs", async () => {
  // Arrange — same shape as the browsing cap test: oldest is the only
  // profile match; newer ones are irrelevant.
  const oldestRelevant: JobPosting = {
    ...fakeJob(1, "2026-12-01T10:00:00.000Z"),
    title: "Backend Developer",
    description:
      "Backend role with TypeScript and Node, English communication.",
  };
  const manager = fakeScraperManager([
    oldestRelevant,
    fakeJob(2, "2026-12-10T10:00:00.000Z"),
    fakeJob(3, "2026-12-05T10:00:00.000Z"),
  ]);

  // Act — no ignoreMatchFilter: bare /positions mode (MIN_MATCH_SCORE gate).
  const results = await searchCompatibleJobs(
    testProfile,
    null,
    "",
    10,
    manager,
    {
      skipContactEnrichment: true,
      recordSeen: false,
      recentFirst: true,
      maxEvaluations: 2,
    },
  );

  // Assert — the relevant oldest job was evaluated and passes the gate;
  // the irrelevant newer jobs fall below it.
  assertEquals(results.map((result) => result.job.id), ["fake-job-1"]);
  assert(results[0].evaluation.matchScore >= 10);
});

// Objective: evaluation sends an explicit output-token limit and instructs
// brief, capped reasons so the structured JSON cannot truncate mid-string.
Deno.test("evaluateJobAdherence caps output tokens and brief reasons", async () => {
  // Arrange
  const prompts: string[] = [];
  let capturedOptions: LLMRequestOptions | undefined;
  const llm: LLMProvider = {
    chatCompletion: () => Promise.reject(new Error("unused")),
    generateStructuredJSON: <T>(
      messages: ChatMessage[],
      _schema: unknown,
      options?: LLMRequestOptions,
    ): Promise<T> => {
      prompts.push(messages.map((message) => message.content).join("\n"));
      capturedOptions = options;
      return Promise.resolve({
        matchScore: 5,
        shouldApply: false,
        matchReasons: ["Different field"],
        concerns: [],
        missingRequirements: [],
        seniorityMatch: false,
        locationMatch: true,
        jobLanguage: "en",
        coverLetterLanguage: "English",
        summary: "Mismatch",
      } as T);
    },
  };

  // Act
  const evaluation = await evaluateJobAdherence(
    llm,
    testProfile,
    "cv markdown",
    fakeJob(99),
    70,
  );

  // Assert
  assertEquals(evaluation.matchScore, 5);
  assertEquals(evaluation.shouldApply, false);
  assertEquals(capturedOptions, { temperature: 0, maxTokens: 4_000 });
  assertStringIncludes(prompts[0] ?? "", "at most 5");
  assertStringIncludes(prompts[0] ?? "", "output token limit");
});

function fakeLlm(matchScore: number, shouldApply: boolean): LLMProvider {
  return {
    chatCompletion: () => Promise.resolve("letter body"),
    generateStructuredJSON: <T>() =>
      Promise.resolve({
        matchScore,
        shouldApply,
        matchReasons: ["Matches"],
        concerns: [],
        missingRequirements: [],
        seniorityMatch: true,
        locationMatch: true,
        jobLanguage: "en",
        coverLetterLanguage: "English",
      } as T),
  };
}

function fakeLlmSequence(
  evaluations: Array<{ matchScore: number; shouldApply: boolean }>,
): LLMProvider {
  let index = 0;
  return {
    chatCompletion: () => Promise.resolve("letter body"),
    generateStructuredJSON: <T>() => {
      const evaluation = evaluations[index++] ??
        evaluations[evaluations.length - 1] ??
        { matchScore: 0, shouldApply: false };
      return Promise.resolve({
        matchScore: evaluation.matchScore,
        shouldApply: evaluation.shouldApply,
        matchReasons: ["Matches"],
        concerns: [],
        missingRequirements: [],
        seniorityMatch: true,
        locationMatch: true,
        jobLanguage: "en",
        coverLetterLanguage: "English",
      } as T);
    },
  };
}

function fakeProfileExtractor(): ProfileExtractor {
  return {
    reload: () => Promise.resolve(testProfile),
    cvMarkdown: "cv markdown",
    getSearchKeywords: () => ["backend"],
    readCvMarkdown: () => Promise.resolve("cv markdown"),
  } as unknown as ProfileExtractor;
}

function fakeSqs(sent: JobApplicationMessage[]): SQSService {
  return {
    sendApplication: (application: JobApplicationMessage) => {
      sent.push(application);
      return Promise.resolve("sqs-message-id");
    },
  } as unknown as SQSService;
}

// Objective: a matched job with a public contact is queued to SQS once
// (the consumer then requests Telegram approval when enabled).
Deno.test("runDailyRoutine queues matched job with contact to SQS", async () => {
  // Arrange
  closeDatabase();
  await initDatabase(":memory:");
  const previousMin = Deno.env.get("MIN_MATCH_SCORE");
  const previousMax = Deno.env.get("MAX_JOBS_PER_RUN");
  Deno.env.set("MIN_MATCH_SCORE", "70");
  Deno.env.set("MAX_JOBS_PER_RUN", "50");
  const sent: JobApplicationMessage[] = [];
  const notifications: string[] = [];

  try {
    // Act
    const result = await runDailyRoutine({
      profileExtractor: fakeProfileExtractor(),
      llm: fakeLlm(90, true),
      // hr@example.com would be filtered: example.com is a blocked domain
      // in contactExtractor by design.
      scraperManager: fakeScraperManager([{
        ...fakeJob(1),
        contactEmails: ["hr@kitchenco.com"],
        contactEmail: "hr@kitchenco.com",
      }]),
      sqs: fakeSqs(sent),
      notify: (text) => {
        notifications.push(text);
        return Promise.resolve();
      },
    });

    // Assert
    assertEquals(result.matched, 1);
    assertEquals(result.queued, 1);
    assertEquals(sent.length, 1);
    assertEquals(sent[0]?.contactEmail, "hr@kitchenco.com");
    assert(
      notifications.some((text) => text.includes("Enviadas para SQS: 1")),
    );
  } finally {
    if (previousMin === undefined) Deno.env.delete("MIN_MATCH_SCORE");
    else Deno.env.set("MIN_MATCH_SCORE", previousMin);
    if (previousMax === undefined) Deno.env.delete("MAX_JOBS_PER_RUN");
    else Deno.env.set("MAX_JOBS_PER_RUN", previousMax);
    closeDatabase();
  }
});

// Objective: the daily routine has no score gate -- even a low-match job
// (score 10 < MIN_MATCH_SCORE=70, shouldApply=false) queues when it has a
// public contact email.
Deno.test("runDailyRoutine queues low-match job with contact", async () => {
  // Arrange
  closeDatabase();
  await initDatabase(":memory:");
  const previousMin = Deno.env.get("MIN_MATCH_SCORE");
  const previousMax = Deno.env.get("MAX_JOBS_PER_RUN");
  Deno.env.set("MIN_MATCH_SCORE", "70");
  Deno.env.set("MAX_JOBS_PER_RUN", "50");
  const sent: JobApplicationMessage[] = [];
  const lowMatchJob: JobPosting = {
    ...fakeJob(2),
    // hr@kitchenco.com: example.com is a blocked domain in contactExtractor.
    contactEmails: ["hr@kitchenco.com"],
    contactEmail: "hr@kitchenco.com",
  };

  try {
    // Act
    const result = await runDailyRoutine({
      profileExtractor: fakeProfileExtractor(),
      llm: fakeLlm(10, false),
      scraperManager: fakeScraperManager([lowMatchJob]),
      sqs: fakeSqs(sent),
      notify: () => Promise.resolve(),
    });

    // Assert
    assertEquals(result.evaluated, 1);
    assertEquals(result.matched, 1);
    assertEquals(result.skippedNoContact, 0);
    assertEquals(result.queued, 1);
    assertEquals(sent.length, 1);
    assertEquals(sent[0]?.matchScore, 10);
  } finally {
    if (previousMin === undefined) Deno.env.delete("MIN_MATCH_SCORE");
    else Deno.env.set("MIN_MATCH_SCORE", previousMin);
    if (previousMax === undefined) Deno.env.delete("MAX_JOBS_PER_RUN");
    else Deno.env.set("MAX_JOBS_PER_RUN", previousMax);
    closeDatabase();
  }
});

// Objective: with no score gate in the daily routine, jobs at and below
// MIN_MATCH_SCORE=10 both queue when they have a contact email, regardless
// of the LLM's shouldApply advice; the score is still recorded.
Deno.test("runDailyRoutine queues scores 10 and 9 with contact at MIN_MATCH_SCORE=10", async () => {
  // Arrange
  closeDatabase();
  await initDatabase(":memory:");
  const previousMin = Deno.env.get("MIN_MATCH_SCORE");
  const previousMax = Deno.env.get("MAX_JOBS_PER_RUN");
  Deno.env.set("MIN_MATCH_SCORE", "10");
  Deno.env.set("MAX_JOBS_PER_RUN", "50");
  const sent: JobApplicationMessage[] = [];
  // hr@kitchenco.com: example.com is a blocked domain in contactExtractor.
  const atThreshold: JobPosting = {
    ...fakeJob(10),
    contactEmails: ["hr@kitchenco.com"],
    contactEmail: "hr@kitchenco.com",
  };
  const belowThreshold: JobPosting = {
    ...fakeJob(11),
    contactEmails: ["hr@kitchenco.com"],
    contactEmail: "hr@kitchenco.com",
  };

  try {
    // Act
    const result = await runDailyRoutine({
      profileExtractor: fakeProfileExtractor(),
      llm: fakeLlmSequence([
        { matchScore: 10, shouldApply: false },
        { matchScore: 9, shouldApply: true },
      ]),
      scraperManager: fakeScraperManager([atThreshold, belowThreshold]),
      sqs: fakeSqs(sent),
      notify: () => Promise.resolve(),
    });

    // Assert
    assertEquals(result.evaluated, 2);
    assertEquals(result.matched, 2);
    assertEquals(result.queued, 2);
    assertEquals(result.skippedNoContact, 0);
    assertEquals(sent.length, 2);
    assertEquals(sent[0]?.contactEmail, "hr@kitchenco.com");
    assertEquals(sent[0]?.matchScore, 10);
    assertEquals(sent[1]?.matchScore, 9);
  } finally {
    if (previousMin === undefined) Deno.env.delete("MIN_MATCH_SCORE");
    else Deno.env.set("MIN_MATCH_SCORE", previousMin);
    if (previousMax === undefined) Deno.env.delete("MAX_JOBS_PER_RUN");
    else Deno.env.set("MAX_JOBS_PER_RUN", previousMax);
    closeDatabase();
  }
});

// Objective: a job (even with a high score) without a public contact email
// is counted only as skippedNoContact -- never matched, never queued to
// SQS -- the "Sem email público: 6 | SQS: 0" shape seen in production.
Deno.test("runDailyRoutine counts job without contact as skippedNoContact", async () => {
  // Arrange
  closeDatabase();
  await initDatabase(":memory:");
  const previousMin = Deno.env.get("MIN_MATCH_SCORE");
  const previousMax = Deno.env.get("MAX_JOBS_PER_RUN");
  Deno.env.set("MIN_MATCH_SCORE", "10");
  Deno.env.set("MAX_JOBS_PER_RUN", "50");
  const sent: JobApplicationMessage[] = [];
  const notifications: string[] = [];
  const noContactJob: JobPosting = {
    ...fakeJob(20),
    contactEmails: [],
    contactEmail: undefined,
    description: "Backend role, apply on our careers page.",
    // Unreachable URL: contact enrichment must fail fast, not hit network.
    url: "http://127.0.0.1:9/jobs/20",
  };

  try {
    // Act
    const result = await runDailyRoutine({
      profileExtractor: fakeProfileExtractor(),
      llm: fakeLlm(90, true),
      scraperManager: fakeScraperManager([noContactJob]),
      sqs: fakeSqs(sent),
      notify: (text) => {
        notifications.push(text);
        return Promise.resolve();
      },
    });

    // Assert
    assertEquals(result.evaluated, 1);
    assertEquals(result.matched, 0);
    assertEquals(result.matchingJobs.length, 0);
    assertEquals(result.skippedNoContact, 1);
    assertEquals(result.queued, 0);
    assertEquals(sent.length, 0);
    assert(
      notifications.some((text) => text.includes("Sem email público: 1")),
    );
  } finally {
    if (previousMin === undefined) Deno.env.delete("MIN_MATCH_SCORE");
    else Deno.env.set("MIN_MATCH_SCORE", previousMin);
    if (previousMax === undefined) Deno.env.delete("MAX_JOBS_PER_RUN");
    else Deno.env.set("MAX_JOBS_PER_RUN", previousMax);
    closeDatabase();
  }
});

// Objective: runDailyRoutine scrapes up to MAX_JOBS_PER_RUN * 3 jobs but
// evaluates at most MAX_JOBS_PER_RUN unseen jobs (150 scraped -> 50 evaluated
// at the defaults); jobs past the cap are not recorded as seen. With no
// score gate, all 50 evaluated jobs (each with a contact email) queue.
Deno.test("runDailyRoutine evaluates at most MAX_JOBS_PER_RUN of 150 scraped jobs", async () => {
  // Arrange
  closeDatabase();
  await initDatabase(":memory:");
  const previousMin = Deno.env.get("MIN_MATCH_SCORE");
  const previousMax = Deno.env.get("MAX_JOBS_PER_RUN");
  Deno.env.set("MIN_MATCH_SCORE", "10");
  Deno.env.set("MAX_JOBS_PER_RUN", "50");
  const sent: JobApplicationMessage[] = [];
  const jobs: JobPosting[] = Array.from({ length: 150 }, (_, index) => ({
    ...fakeJob(index + 1),
    contactEmails: ["hr@kitchenco.com"],
    contactEmail: "hr@kitchenco.com",
  }));

  try {
    // Act -- score 5 is below MIN_MATCH_SCORE for every job, but there is
    // no score gate; each job's contact email is already in its metadata,
    // so enrichment needs no network fetch and every evaluated job queues.
    const result = await runDailyRoutine({
      profileExtractor: fakeProfileExtractor(),
      llm: fakeLlm(5, true),
      scraperManager: fakeScraperManager(jobs),
      sqs: fakeSqs(sent),
      notify: () => Promise.resolve(),
    });

    // Assert
    assertEquals(result.scraped, 150);
    assertEquals(result.newJobs, 150);
    assertEquals(result.alreadySeen, 0);
    assertEquals(result.evaluated, 50);
    assertEquals(result.skippedNoContact, 0);
    assertEquals(result.matched, 50);
    assertEquals(result.queued, 50);
    assertEquals(sent.length, 50);
    assertEquals(hasSeenJob("fake-job-1"), true);
    assertEquals(hasSeenJob("fake-job-50"), true);
    assertEquals(hasSeenJob("fake-job-51"), false);
    assertEquals(hasSeenJob("fake-job-150"), false);
  } finally {
    if (previousMin === undefined) Deno.env.delete("MIN_MATCH_SCORE");
    else Deno.env.set("MIN_MATCH_SCORE", previousMin);
    if (previousMax === undefined) Deno.env.delete("MAX_JOBS_PER_RUN");
    else Deno.env.set("MAX_JOBS_PER_RUN", previousMax);
    closeDatabase();
  }
});

// Objective: the daily routine processes/queues unseen jobs most recent
// first (`postedAt` descending, undated last) like /positions, regardless of
// the order the scrapers returned them in.
Deno.test("runDailyRoutine queues jobs most recent first", async () => {
  // Arrange
  closeDatabase();
  await initDatabase(":memory:");
  const previousMin = Deno.env.get("MIN_MATCH_SCORE");
  const previousMax = Deno.env.get("MAX_JOBS_PER_RUN");
  Deno.env.set("MIN_MATCH_SCORE", "10");
  Deno.env.set("MAX_JOBS_PER_RUN", "50");
  const sent: JobApplicationMessage[] = [];
  // hr@kitchenco.com: example.com is a blocked domain in contactExtractor.
  const withContact = (job: JobPosting): JobPosting => ({
    ...job,
    contactEmails: ["hr@kitchenco.com"],
    contactEmail: "hr@kitchenco.com",
  });

  try {
    // Act
    const result = await runDailyRoutine({
      profileExtractor: fakeProfileExtractor(),
      llm: fakeLlm(90, true),
      scraperManager: fakeScraperManager([
        withContact(fakeJob(41, "2026-12-01T10:00:00.000Z")), // oldest
        withContact(fakeJob(42, "2026-12-10T10:00:00.000Z")), // newest
        withContact(fakeJob(43, "2026-12-05T10:00:00.000Z")), // middle
        withContact(fakeJob(44)), // undated -> last
      ]),
      sqs: fakeSqs(sent),
      notify: () => Promise.resolve(),
    });

    // Assert
    assertEquals(result.queued, 4);
    assertEquals(sent.map((application) => application.jobId), [
      "fake-job-42",
      "fake-job-43",
      "fake-job-41",
      "fake-job-44",
    ]);
    assertEquals(
      result.applications.map((application) => application.jobId),
      ["fake-job-42", "fake-job-43", "fake-job-41", "fake-job-44"],
    );
    assertEquals(result.matchingJobs.map((scored) => scored.job.id), [
      "fake-job-42",
      "fake-job-43",
      "fake-job-41",
      "fake-job-44",
    ]);
  } finally {
    if (previousMin === undefined) Deno.env.delete("MIN_MATCH_SCORE");
    else Deno.env.set("MIN_MATCH_SCORE", previousMin);
    if (previousMax === undefined) Deno.env.delete("MAX_JOBS_PER_RUN");
    else Deno.env.set("MAX_JOBS_PER_RUN", previousMax);
    closeDatabase();
  }
});

// Objective: the MAX_JOBS_PER_RUN cap in the daily routine applies to the
// most recent unseen jobs, not the first ones the scrapers returned.
Deno.test("runDailyRoutine cap selects most recent unseen jobs", async () => {
  // Arrange
  closeDatabase();
  await initDatabase(":memory:");
  const previousMin = Deno.env.get("MIN_MATCH_SCORE");
  const previousMax = Deno.env.get("MAX_JOBS_PER_RUN");
  Deno.env.set("MIN_MATCH_SCORE", "10");
  Deno.env.set("MAX_JOBS_PER_RUN", "2");
  const sent: JobApplicationMessage[] = [];
  // hr@kitchenco.com: example.com is a blocked domain in contactExtractor.
  const withContact = (job: JobPosting): JobPosting => ({
    ...job,
    contactEmails: ["hr@kitchenco.com"],
    contactEmail: "hr@kitchenco.com",
  });

  try {
    // Act
    const result = await runDailyRoutine({
      profileExtractor: fakeProfileExtractor(),
      llm: fakeLlm(90, true),
      scraperManager: fakeScraperManager([
        withContact(fakeJob(51, "2026-12-01T10:00:00.000Z")), // oldest
        withContact(fakeJob(52, "2026-12-05T10:00:00.000Z")), // middle
        withContact(fakeJob(53, "2026-12-10T10:00:00.000Z")), // newest
        withContact(fakeJob(54)), // undated -> beyond the cap
      ]),
      sqs: fakeSqs(sent),
      notify: () => Promise.resolve(),
    });

    // Assert
    assertEquals(result.evaluated, 2);
    assertEquals(result.queued, 2);
    assertEquals(sent.map((application) => application.jobId), [
      "fake-job-53",
      "fake-job-52",
    ]);
    assertEquals(hasSeenJob("fake-job-53"), true);
    assertEquals(hasSeenJob("fake-job-52"), true);
    assertEquals(hasSeenJob("fake-job-51"), false);
    assertEquals(hasSeenJob("fake-job-54"), false);
  } finally {
    if (previousMin === undefined) Deno.env.delete("MIN_MATCH_SCORE");
    else Deno.env.set("MIN_MATCH_SCORE", previousMin);
    if (previousMax === undefined) Deno.env.delete("MAX_JOBS_PER_RUN");
    else Deno.env.set("MAX_JOBS_PER_RUN", previousMax);
    closeDatabase();
  }
});

// Objective: with no LLM, there is no score gate either -- every evaluated
// job goes through the contact check. Neither job here has a usable contact
// (one has none and its page is unreachable; the other's hr@example.com is
// a blocked domain), so both end skipped_no_contact and never reach the
// cover-letter step that would require an LLM.
Deno.test("runDailyRoutine heuristic fallback skips jobs without contact regardless of score", async () => {
  // Arrange
  closeDatabase();
  await initDatabase(":memory:");
  const previousMin = Deno.env.get("MIN_MATCH_SCORE");
  const previousMax = Deno.env.get("MAX_JOBS_PER_RUN");
  Deno.env.set("MIN_MATCH_SCORE", "10");
  Deno.env.set("MAX_JOBS_PER_RUN", "50");
  const sent: JobApplicationMessage[] = [];
  const matchingJob: JobPosting = {
    ...fakeJob(30),
    title: "Backend Developer",
    description:
      "Backend role with TypeScript and Node, English communication.",
    contactEmails: [],
    contactEmail: undefined,
    url: "http://127.0.0.1:9/jobs/30",
  };
  const unrelatedJob: JobPosting = {
    ...fakeJob(31),
    url: "http://127.0.0.1:9/jobs/31",
  };

  try {
    // Act
    const result = await runDailyRoutine({
      profileExtractor: fakeProfileExtractor(),
      llm: null,
      scraperManager: fakeScraperManager([matchingJob, unrelatedJob]),
      sqs: fakeSqs(sent),
      notify: () => Promise.resolve(),
    });

    // Assert
    assertEquals(result.evaluated, 2);
    assertEquals(result.matched, 0);
    assertEquals(result.matchingJobs.length, 0);
    assertEquals(result.skippedNoContact, 2);
    assertEquals(result.queued, 0);
    assertEquals(result.failed, 0);
    assertEquals(sent.length, 0);
    assertEquals(hasSeenJob("fake-job-30"), true);
    assertEquals(hasSeenJob("fake-job-31"), true);
  } finally {
    if (previousMin === undefined) Deno.env.delete("MIN_MATCH_SCORE");
    else Deno.env.set("MIN_MATCH_SCORE", previousMin);
    if (previousMax === undefined) Deno.env.delete("MAX_JOBS_PER_RUN");
    else Deno.env.set("MAX_JOBS_PER_RUN", previousMax);
    closeDatabase();
  }
});
