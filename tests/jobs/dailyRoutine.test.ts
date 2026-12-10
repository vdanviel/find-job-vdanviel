import { assert, assertEquals, assertStringIncludes } from "jsr:@std/assert";
import { closeDatabase, initDatabase } from "../../src/db/database.ts";
import {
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
import { ScraperManager } from "../../src/scrapers/ScraperManager.ts";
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
  // MIN_MATCH_SCORE=20 configuration: 20 passes even when the LLM advises
  // against applying; the human decides on Telegram approval.
  const atThreshold = sanitizeEvaluation(
    { matchScore: 20, shouldApply: false },
    fallback,
    20,
  );
  assertEquals(atThreshold.shouldApply, true);

  const belowThreshold = sanitizeEvaluation(
    { matchScore: 19, shouldApply: true },
    fallback,
    20,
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

function fakeJob(index: number): JobPosting {
  return {
    id: `fake-job-${index}`,
    source: "fake",
    title: `Cook ${index}`,
    company: "Kitchen Co",
    description: "Kitchen cooking food role",
    url: `https://example.com/jobs/${index}`,
    contactEmails: ["hr@example.com"],
    contactEmail: "hr@example.com",
  };
}

function fakeScraperManager(jobs: JobPosting[]): ScraperManager {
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
    "backend",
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
    "backend",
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

// Objective: a low-match job is never queued (and must not need contact
// enrichment/network fetch to be skipped).
Deno.test("runDailyRoutine does not queue low-match job", async () => {
  // Arrange
  closeDatabase();
  await initDatabase(":memory:");
  const previousMin = Deno.env.get("MIN_MATCH_SCORE");
  const previousMax = Deno.env.get("MAX_JOBS_PER_RUN");
  Deno.env.set("MIN_MATCH_SCORE", "70");
  Deno.env.set("MAX_JOBS_PER_RUN", "50");
  const sent: JobApplicationMessage[] = [];
  const unreachableJob: JobPosting = {
    ...fakeJob(2),
    contactEmails: [],
    contactEmail: undefined,
    url: "http://127.0.0.1:9/jobs/2",
  };

  try {
    // Act
    const result = await runDailyRoutine({
      profileExtractor: fakeProfileExtractor(),
      llm: fakeLlm(10, false),
      scraperManager: fakeScraperManager([unreachableJob]),
      sqs: fakeSqs(sent),
      notify: () => Promise.resolve(),
    });

    // Assert
    assertEquals(result.evaluated, 1);
    assertEquals(result.skippedLowMatch, 1);
    assertEquals(result.queued, 0);
    assertEquals(sent.length, 0);
  } finally {
    if (previousMin === undefined) Deno.env.delete("MIN_MATCH_SCORE");
    else Deno.env.set("MIN_MATCH_SCORE", previousMin);
    if (previousMax === undefined) Deno.env.delete("MAX_JOBS_PER_RUN");
    else Deno.env.set("MAX_JOBS_PER_RUN", previousMax);
    closeDatabase();
  }
});
