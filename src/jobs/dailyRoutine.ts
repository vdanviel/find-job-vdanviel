import { env, getInteger } from "../config/env.ts";
import { mapWithConcurrency } from "../scrapers/concurrency.ts";
import {
  hasSeenJob,
  pruneOldSeenJobs,
  recordApplication,
  recordSeenJob,
} from "../db/database.ts";
import type { LLMProvider } from "../services/llm/LLMProvider.ts";
import type { CandidateProfile } from "../services/profile/ProfileExtractor.ts";
import type { ProfileExtractor } from "../services/profile/ProfileExtractor.ts";
import type { JobApplicationMessage } from "../services/queue/SQSService.ts";
import type { SQSService } from "../services/queue/SQSService.ts";
import { ScraperManager } from "../scrapers/ScraperManager.ts";
import { extractContactEmails } from "../scrapers/contactExtractor.ts";
import { filterJobsByQueryTerms } from "../scrapers/queryFilter.ts";
import type { JobPosting } from "../scrapers/types.ts";
import { sha256 } from "../utils/hash.ts";
import { normalizedCoverLetterLanguage } from "../utils/language.ts";
import { cleanText, truncate } from "../utils/text.ts";
import { fetchText } from "../utils/http.ts";
import { notifyTelegramToAllKnownChats } from "../bot/telegram.ts";

export interface JobEvaluation {
  matchScore: number;
  shouldApply: boolean;
  matchReasons: string[];
  concerns: string[];
  missingRequirements: string[];
  seniorityMatch: boolean;
  locationMatch: boolean;
  jobLanguage: string;
  coverLetterLanguage: string;
  summary?: string;
}

export interface ScoredJob {
  job: JobPosting;
  evaluation: JobEvaluation;
}

export interface SearchCompatibleJobsOptions {
  /** Return top-scored jobs regardless of MIN_MATCH_SCORE/shouldApply (e.g. browsing by area). */
  ignoreMatchFilter?: boolean;
  /**
   * Match-score gate when `ignoreMatchFilter` is false; defaults to
   * `MIN_MATCH_SCORE` from the environment. Also drives the evaluation
   * threshold so sanitized/heuristic `shouldApply` uses the same value.
   */
  minMatchScore?: number;
  /** Skip per-job contact-page fetches (enrichContactEmails) in the evaluation loop. */
  skipContactEnrichment?: boolean;
  /** Skip recording evaluated jobs as seen when false (e.g. /positions browsing must not pollute seen_jobs). */
  recordSeen?: boolean;
  /**
   * When set, pre-rank scraped jobs by the cheap local heuristic score and
   * evaluate at most this many jobs (e.g. /positions caps LLM evaluations).
   */
  maxEvaluations?: number;
  /**
   * Order by most recent posting first (`postedAt` descending; jobs without
   * a valid date go last, match score breaks ties) — used by /positions.
   * When false, results are ordered by match score as before.
   */
  recentFirst?: boolean;
}

export interface DailyRoutineResult {
  startedAt: string;
  finishedAt: string;
  profileSource: string;
  keywords: string[];
  scraped: number;
  newJobs: number;
  alreadySeen: number;
  evaluated: number;
  matched: number;
  queued: number;
  skippedNoContact: number;
  failed: number;
  prunedOldJobs: number;
  matchingJobs: ScoredJob[];
  applications: JobApplicationMessage[];
}

interface PreparedDailyJob {
  job: JobPosting;
  evaluation: JobEvaluation;
  contactEmail?: string;
  error?: unknown;
}

/** Bounded parallelism for the per-job LLM evaluation/enrichment phase. */
function evaluationConcurrency(): number {
  return Math.max(1, Math.min(8, getInteger("JOB_EVALUATION_CONCURRENCY", 3)));
}

export interface DailyRoutineOptions {
  profileExtractor: ProfileExtractor;
  llm: LLMProvider | null;
  scraperManager?: ScraperManager;
  sqs?: SQSService;
  query?: string;
  notify?: (text: string) => Promise<void>;
  /**
   * Process unseen jobs most recent first (`postedAt` descending; jobs
   * without a valid date go last, match score breaks ties) — including
   * which jobs fall within MAX_JOBS_PER_RUN — like /positions.
   * Defaults to true; set false to keep scraper-return order.
   */
  recentFirst?: boolean;
}

export const jobEvaluationSchema = {
  type: "object",
  properties: {
    matchScore: { type: "number", minimum: 0, maximum: 100 },
    shouldApply: { type: "boolean" },
    matchReasons: { type: "array", items: { type: "string" }, maxItems: 5 },
    concerns: { type: "array", items: { type: "string" }, maxItems: 5 },
    missingRequirements: {
      type: "array",
      items: { type: "string" },
      maxItems: 5,
    },
    seniorityMatch: { type: "boolean" },
    locationMatch: { type: "boolean" },
    jobLanguage: { type: "string" },
    coverLetterLanguage: { type: "string" },
    summary: { type: "string" },
  },
  required: [
    "matchScore",
    "shouldApply",
    "matchReasons",
    "concerns",
    "missingRequirements",
    "seniorityMatch",
    "locationMatch",
    "jobLanguage",
    "coverLetterLanguage",
  ],
  additionalProperties: false,
} as const;

export async function runDailyRoutine(
  options: DailyRoutineOptions,
): Promise<DailyRoutineResult> {
  const startedAt = new Date().toISOString();
  const notify = options.notify ?? notifyTelegramToAllKnownChats;
  const scraperManager = options.scraperManager ?? new ScraperManager();
  const prunedOldJobs = pruneOldSeenJobs(1);
  const profile = await options.profileExtractor.reload();
  const cvMarkdown = options.profileExtractor.cvMarkdown ||
    await options.profileExtractor.readCvMarkdown();
  const keywords = options.profileExtractor.getSearchKeywords(options.query);
  const maxJobs = Math.max(1, env.MAX_JOBS_PER_RUN);

  const result: DailyRoutineResult = {
    startedAt,
    finishedAt: "",
    profileSource: profile.professionalSummary ? "data/cv.md" : "empty-profile",
    keywords,
    scraped: 0,
    newJobs: 0,
    alreadySeen: 0,
    evaluated: 0,
    matched: 0,
    queued: 0,
    skippedNoContact: 0,
    failed: 0,
    prunedOldJobs,
    matchingJobs: [],
    applications: [],
  };

  let scrapedJobs: JobPosting[] = [];
  try {
    scrapedJobs = await scraperManager.searchForProfile(
      profile,
      options.query,
      Math.max(maxJobs * 3, maxJobs),
    );
  } catch (error) {
    result.failed++;
    await notify(`❌ Falha ao buscar vagas: ${formatError(error)}`).catch(() =>
      undefined
    );
    result.finishedAt = new Date().toISOString();
    return result;
  }
  result.scraped = scrapedJobs.length;

  const unseenJobs = scrapedJobs.filter((job) => !hasSeenJob(job.id));
  result.alreadySeen = scrapedJobs.length - unseenJobs.length;
  result.newJobs = unseenJobs.length;
  // Most recent first (like /positions): sort BEFORE the MAX_JOBS_PER_RUN
  // slice so the cap selects the most recent unseen jobs, not whichever the
  // scrapers happened to return first. Heuristic score breaks date ties
  // here; Phase B re-sorts ties by the evaluated match score.
  const recentFirst = options.recentFirst !== false;
  const orderedJobs = recentFirst
    ? [...unseenJobs].sort((a, b) => {
      const byRecency = compareJobsByRecency(a, b);
      return byRecency !== 0
        ? byRecency
        : heuristicEvaluation(profile, b).matchScore -
          heuristicEvaluation(profile, a).matchScore;
    })
    : unseenJobs;
  const jobsToEvaluate = orderedJobs.slice(0, maxJobs);
  console.info(
    `[daily] scraped=${result.scraped} new=${result.newJobs} alreadySeen=${result.alreadySeen} evaluating=${jobsToEvaluate.length} approvalRequired=${env.REQUIRE_TELEGRAM_APPROVAL}`,
  );

  // Phase A (bounded concurrency): score each job and enrich contacts.
  // No match-score gate here: every evaluated job is a candidate and the
  // only hard requirement is a public contact email.
  const preparedJobs = await mapWithConcurrency(
    jobsToEvaluate,
    evaluationConcurrency(),
    async (job): Promise<PreparedDailyJob> => {
      try {
        const evaluation = await evaluateJobAdherence(
          options.llm,
          profile,
          cvMarkdown,
          job,
        );
        await enrichContactEmails(job);
        return { job, evaluation, contactEmail: chooseContactEmail(job) };
      } catch (error) {
        return { job, evaluation: heuristicEvaluation(profile, job), error };
      }
    },
  );
  const outcomes = preparedJobs.flatMap((settled) =>
    settled.status === "fulfilled" ? [settled.value] : []
  );
  if (recentFirst) {
    // Date ties (incl. undated jobs) fall back to the evaluated match score.
    outcomes.sort((a, b) => compareScoredJobsByRecency(a, b));
  }

  // Phase B (sequential, most-recent-first order when recentFirst):
  // cover letters + SQS publishing.
  for (const [index, outcome] of outcomes.entries()) {
    const { job, evaluation, contactEmail } = outcome;
    if (outcome.error) {
      result.failed++;
      console.warn(
        `[daily] failed for ${job.title} (${job.url}): ${
          formatError(outcome.error)
        }`,
      );
      await notify(
        `⚠️ Falha processando vaga: ${job.title}\n${
          formatError(outcome.error)
        }`,
      ).catch(() => undefined);
      continue;
    }
    try {
      result.evaluated++;
      const scored = { job, evaluation };
      const matchScore = evaluation.matchScore;
      if (!contactEmail) {
        result.skippedNoContact++;
        console.info(
          `[daily] ${
            index + 1
          }/${jobsToEvaluate.length} skipped_no_contact score=${matchScore} job="${job.title}" source=${job.source}`,
        );
        recordSeenJob({
          id: job.id,
          source: job.source,
          sourceId: job.sourceId,
          title: job.title,
          company: job.company,
          url: job.url,
          matchScore,
          status: "skipped_no_contact",
          payload: scored,
        });
        continue;
      }

      result.matched++;
      result.matchingJobs.push(scored);

      if (!options.llm) {
        throw new Error(
          "No configured LLM provider; cannot generate personalized cover letter.",
        );
      }

      const coverLetter = await generateCoverLetter(
        options.llm,
        profile,
        cvMarkdown,
        job,
        evaluation,
      );
      const applicationId = await sha256(
        `${job.id}\n${contactEmail}\n${job.url}`,
      );
      const application: JobApplicationMessage = {
        type: "job_application",
        id: applicationId,
        jobId: job.id,
        job: {
          id: job.id,
          source: String(job.source),
          sourceId: job.sourceId,
          title: job.title,
          company: job.company,
          description: truncate(job.description, 20_000),
          url: job.url,
          applyUrl: job.applyUrl,
          location: job.location,
          country: job.country,
          remote: job.remote,
          language: evaluation.jobLanguage,
          postedAt: job.postedAt,
          contactEmail,
          contactEmails: job.contactEmails,
        },
        contactEmail,
        recipientEmail: contactEmail,
        subject: buildSubject(job, profile),
        coverLetter,
        coverLetterLanguage: evaluation.coverLetterLanguage,
        jobLanguage: evaluation.jobLanguage,
        matchScore,
        matchReasons: evaluation.matchReasons,
        createdAt: new Date().toISOString(),
      };

      if (!options.sqs) {
        throw new Error("SQSService is required to publish applications.");
      }
      await options.sqs.sendApplication(application);
      result.queued++;
      console.info(
        `[daily] ${
          index + 1
        }/${jobsToEvaluate.length} queued score=${matchScore} job="${job.title}" -> ${contactEmail} approvalRequired=${env.REQUIRE_TELEGRAM_APPROVAL}`,
      );
      result.applications.push(application);
      recordSeenJob({
        id: job.id,
        source: job.source,
        sourceId: job.sourceId,
        title: job.title,
        company: job.company,
        url: job.url,
        contactEmail,
        matchScore,
        status: "queued",
        payload: application,
      });
      recordApplication({
        id: applicationId,
        jobId: job.id,
        status: "queued",
        contactEmail,
        payload: application,
      });
    } catch (error) {
      result.failed++;
      console.warn(
        `[daily] failed for ${job.title} (${job.url}): ${formatError(error)}`,
      );
      await notify(
        `⚠️ Falha processando vaga: ${job.title}\n${formatError(error)}`,
      ).catch(() => undefined);
    }
  }

  result.finishedAt = new Date().toISOString();
  console.info(`[daily] ${formatDailySummary(result).replace(/\n/g, " | ")}`);
  await notify(formatDailySummary(result)).catch((error) =>
    console.warn(`Telegram summary failed: ${formatError(error)}`)
  );
  return result;
}

export async function evaluateJobAdherence(
  llm: LLMProvider | null,
  profile: CandidateProfile,
  cvMarkdown: string,
  job: JobPosting,
  minMatchScore = env.MIN_MATCH_SCORE,
): Promise<JobEvaluation> {
  const fallback = heuristicEvaluation(profile, job, minMatchScore);
  if (!llm) return fallback;

  try {
    const raw = await llm.generateStructuredJSON<unknown>(
      [
        {
          role: "system",
          content:
            `You evaluate job-opening adherence to a candidate's real resume.
Use only evidence in the CV and job posting. Do not invent experience.
- matchScore: 0-100 overall adherence considering target role, seniority, stack/skills, languages, location preferences, domain and professional fit.
- shouldApply: true when matchScore is strong enough and no disqualifying mismatch exists.
- matchReasons: at most 5 concise concrete reasons, one short sentence each.
- concerns: at most 5 risks or caveats, one short sentence each.
- missingRequirements: at most 5 job requirements not evidenced in the CV, one short sentence each.
- Keep every text field brief so the complete JSON fits within the output token limit.
- seniorityMatch / locationMatch: booleans.
- jobLanguage: ISO 639-1 code if determinable (pt, en, es, fr, de, it...), otherwise "unknown".
- coverLetterLanguage: language the cover letter must be written in — "Portuguese" only when the opening is in Portuguese, "English" for every other opening.
Return JSON matching schema.`,
        },
        {
          role: "user",
          content: JSON.stringify({
            candidateProfile: profile,
            cvMarkdown: truncate(cvMarkdown, 50_000),
            job: {
              title: job.title,
              company: job.company,
              description: truncate(job.description, 30_000),
              url: job.url,
              location: job.location,
              country: job.country,
              remote: job.remote,
              seniority: job.seniority,
              tags: job.tags,
              source: job.source,
            },
          }),
        },
      ],
      jobEvaluationSchema,
      { temperature: 0, maxTokens: 4_000 },
    );
    return sanitizeEvaluation(raw, fallback, minMatchScore);
  } catch (error) {
    console.warn(
      `LLM job evaluation failed; using heuristic evaluation: ${
        formatError(error)
      }`,
    );
    return fallback;
  }
}

export async function generateCoverLetter(
  llm: LLMProvider,
  profile: CandidateProfile,
  cvMarkdown: string,
  job: JobPosting,
  evaluation: JobEvaluation,
): Promise<string> {
  // Portuguese openings → Portuguese letter; everything else → English.
  // Normalized here (not just in evaluation) so the written letter always
  // matches the CV variant the mailer derives from the same languages.
  const language = normalizedCoverLetterLanguage(
    evaluation.jobLanguage,
    evaluation.coverLetterLanguage,
  );
  const output = await llm.chatCompletion(
    [
      {
        role: "system",
        content: `You write concise, personalized job-application cover letters.
Output ONLY the letter body in ${language}; no markdown, no subject line, no explanations.
${
          language === "Portuguese"
            ? "Write in Brazilian Portuguese (pt-BR)."
            : "Write in English."
        }
The cover letter must be in the language of the job opening. Use a professional but human tone.
Tailor it to the job title, company, requirements and opportunities, but NEVER invent facts, employers, dates, credentials, skills, salary, work authorization or experience not supported by the CV.
Use concrete evidence from the CV. Address the recruitment team/company neutrally. Keep it ready to send.`,
      },
      {
        role: "user",
        content: JSON.stringify({
          targetLanguage: language,
          jobLanguageCode: evaluation.jobLanguage,
          candidateProfile: profile,
          cvMarkdown: truncate(cvMarkdown, 50_000),
          job: {
            title: job.title,
            company: job.company,
            description: truncate(job.description, 30_000),
            location: job.location,
            url: job.url,
            matchReasons: evaluation.matchReasons,
            missingRequirements: evaluation.missingRequirements,
          },
        }),
      },
    ],
    { temperature: 0.35, maxTokens: 1_800 },
  );
  return output.trim().replace(/^```(?:\w+)?\s*([\s\S]*?)\s*```$/i, "$1")
    .trim();
}

export async function searchCompatibleJobs(
  profile: CandidateProfile,
  llm: LLMProvider | null,
  query: string,
  limit = 10,
  scraperManager = new ScraperManager(),
  options: SearchCompatibleJobsOptions = {},
): Promise<ScoredJob[]> {
  let cvMarkdown = "";
  try {
    cvMarkdown = await Deno.readTextFile(env.CV_MD_PATH);
  } catch (error) {
    if (!(error instanceof Deno.errors.NotFound)) throw error;
  }

  // ScraperManager already applies the literal term filter before its limit
  // slice; re-applying here keeps the guarantee for injected managers too.
  const scraped = filterJobsByQueryTerms(
    await scraperManager.searchForProfile(
      profile,
      query,
      Math.max(limit * 3, limit),
    ),
    query,
  );
  const maxEvaluations = options.maxEvaluations;
  const jobsToEvaluate = typeof maxEvaluations === "number"
    ? [...scraped]
      .map((job) => ({
        job,
        score: heuristicEvaluation(profile, job).matchScore,
      }))
      .sort((a, b) => {
        const byScore = b.score - a.score;
        if (!options.recentFirst) return byScore;
        // Gated searches (bare /positions) must spend the evaluation budget
        // on the most profile-relevant jobs; recency only breaks heuristic
        // ties here and still decides the final display order below.
        // Browsing searches (ignoreMatchFilter) keep the recency cap.
        if (!options.ignoreMatchFilter) {
          return byScore !== 0 ? byScore : compareJobsByRecency(a.job, b.job);
        }
        const byRecency = compareJobsByRecency(a.job, b.job);
        return byRecency !== 0 ? byRecency : byScore;
      })
      .slice(0, Math.max(0, maxEvaluations))
      .map(({ job }) => job)
    : options.recentFirst
    ? [...scraped].sort(compareJobsByRecency)
    : scraped;
  const minMatchScore = Math.max(
    0,
    Math.min(100, options.minMatchScore ?? env.MIN_MATCH_SCORE),
  );

  // Bounded-concurrency evaluation (was a sequential LLM call per job).
  let acceptedCount = 0;
  const settled = await mapWithConcurrency(
    jobsToEvaluate,
    evaluationConcurrency(),
    async (job) => {
      if (acceptedCount >= limit) return null;
      if (!options.skipContactEnrichment) {
        await enrichContactEmails(job);
      }
      const evaluation = await evaluateJobAdherence(
        llm,
        profile,
        cvMarkdown,
        job,
        minMatchScore,
      );
      const accepted = options.ignoreMatchFilter ||
        (evaluation.matchScore >= minMatchScore && evaluation.shouldApply);
      if (accepted) acceptedCount++;
      if (options.recordSeen !== false) {
        try {
          recordSeenJob({
            id: job.id,
            source: job.source,
            sourceId: job.sourceId,
            title: job.title,
            company: job.company,
            url: job.url,
            contactEmail: job.contactEmail,
            matchScore: evaluation.matchScore,
            status: "viewed",
            payload: { job, evaluation },
          });
        } catch {
          // Search should not fail just because local history could not be updated.
        }
      }
      return accepted ? { job, evaluation } : null;
    },
  );
  const output: ScoredJob[] = settled.flatMap((result) =>
    result.status === "fulfilled" && result.value ? [result.value] : []
  );

  return (options.recentFirst
    ? output.sort(compareScoredJobsByRecency)
    : output.sort((a, b) => b.evaluation.matchScore - a.evaluation.matchScore))
    .slice(0, limit);
}

/**
 * Epoch ms of a job's posting date, or `-Infinity` when missing/invalid so
 * undated jobs always sort after dated ones. Pure and defensive: `postedAt`
 * is `string | undefined` and some boards never send a date.
 */
export function jobPostedAtTime(job: JobPosting): number {
  if (!job.postedAt) return Number.NEGATIVE_INFINITY;
  const timestamp = new Date(job.postedAt).getTime();
  return Number.isNaN(timestamp) ? Number.NEGATIVE_INFINITY : timestamp;
}

/** Most recent posting first; undated/invalid dates go last. */
export function compareJobsByRecency(a: JobPosting, b: JobPosting): number {
  const aTime = jobPostedAtTime(a);
  const bTime = jobPostedAtTime(b);
  if (aTime === bTime) return 0;
  if (aTime === Number.NEGATIVE_INFINITY) return 1;
  if (bTime === Number.NEGATIVE_INFINITY) return -1;
  return bTime - aTime;
}

/** Most recent first; equal/missing dates fall back to match score. */
export function compareScoredJobsByRecency(a: ScoredJob, b: ScoredJob): number {
  const byRecency = compareJobsByRecency(a.job, b.job);
  return byRecency !== 0
    ? byRecency
    : b.evaluation.matchScore - a.evaluation.matchScore;
}

export function sanitizeEvaluation(
  value: unknown,
  fallback: JobEvaluation,
  minMatchScore = env.MIN_MATCH_SCORE,
): JobEvaluation {
  const root = typeof value === "object" && value !== null
    ? value as Record<string, unknown>
    : {};
  const matchScore = clampNumber(
    root.matchScore ?? root.adherenceScore ?? root.score ?? fallback.matchScore,
    0,
    100,
  );
  const jobLanguage =
    cleanText(root.jobLanguage ?? root.language ?? fallback.jobLanguage) ||
    fallback.jobLanguage || "unknown";
  const rawCoverLetterLanguage = cleanText(
    root.coverLetterLanguage ?? root.languageName ?? root.cover_language,
  ) ||
    languageName(jobLanguage) || fallback.coverLetterLanguage || "English";
  // Only Portuguese openings get a Portuguese letter; all others (incl.
  // es/fr/de/unknown) are normalized to English so letter, subject and
  // attached CV variant (derived in the mailer) stay aligned.
  const coverLetterLanguage = normalizedCoverLetterLanguage(
    jobLanguage,
    rawCoverLetterLanguage,
  );
  return {
    matchScore,
    // MIN_MATCH_SCORE is the single gate: the LLM's shouldApply is advisory
    // only. A human approves/rejects each queued application on Telegram.
    shouldApply: matchScore >= minMatchScore && matchScore > 0,
    matchReasons: stringArray(
      root.matchReasons ?? root.reasons ?? fallback.matchReasons,
    ).slice(0, 12),
    concerns: stringArray(root.concerns ?? fallback.concerns).slice(0, 12),
    missingRequirements: stringArray(
      root.missingRequirements ?? root.missing_requirements ??
        fallback.missingRequirements,
    ).slice(0, 12),
    seniorityMatch: typeof root.seniorityMatch === "boolean"
      ? root.seniorityMatch
      : fallback.seniorityMatch,
    locationMatch: typeof root.locationMatch === "boolean"
      ? root.locationMatch
      : fallback.locationMatch,
    jobLanguage,
    coverLetterLanguage,
    summary: cleanText(root.summary) || fallback.summary,
  };
}

export function heuristicEvaluation(
  profile: CandidateProfile,
  job: JobPosting,
  minMatchScore = env.MIN_MATCH_SCORE,
): JobEvaluation {
  const jobText = `${job.title}\n${job.description}\n${
    (job.tags ?? []).join(" ")
  }`.toLowerCase();
  const targetTerms = uniqStrings([
    ...profile.targetPositions,
    ...profile.stackSkills,
    ...profile.searchKeywords,
    ...profile.languages,
  ]).slice(0, 50);
  const hits = targetTerms.filter((term) =>
    term.length > 1 && jobText.includes(term.toLowerCase())
  );
  const titleHit = profile.targetPositions.some((position) =>
    position.toLowerCase().split(/\s+/).some((part) =>
      part.length > 3 && job.title.toLowerCase().includes(part)
    )
  );
  const matchScore = Math.min(
    85,
    Math.round((hits.length / Math.max(4, targetTerms.length)) * 70) +
      (titleHit ? 20 : 0),
  );
  const jobLanguage = inferJobLanguage(job);
  return {
    matchScore,
    shouldApply: matchScore >= minMatchScore,
    matchReasons: hits.slice(0, 8).map((term) =>
      `Matches profile term: ${term}`
    ),
    concerns: hits.length
      ? []
      : ["Insufficient evidence of adherence in local keyword matching."],
    missingRequirements: [],
    seniorityMatch: true,
    locationMatch: true,
    jobLanguage,
    coverLetterLanguage: normalizedCoverLetterLanguage(
      jobLanguage,
      languageName(jobLanguage),
    ),
  };
}

export function inferJobLanguage(job: JobPosting): string {
  if (job.language) return job.language.slice(0, 8);
  const text = `${job.title}\n${job.description}`.toLowerCase();
  if (
    /\b(vaga|empresa|requisitos|experiência|experiencia|desenvolvedor|remoto|salário|salario)\b/
      .test(text)
  ) return "pt";
  if (
    /\b(we are looking|requirements|responsibilities|experience|developer|remote|salary)\b/
      .test(text)
  ) return "en";
  if (
    /\b(buscamos|empresa|requisitos|experiencia|desarrollador|remoto)\b/.test(
      text,
    )
  ) return "es";
  if (
    /\b(nous recherchons|poste|expérience|entreprise|télétravail)\b/.test(text)
  ) return "fr";
  if (
    /\b(wir suchen|anforderungen|erfahrung|unternehmen|homeoffice)\b/.test(text)
  ) return "de";
  return job.country === "Brazil" ? "pt" : "en";
}

export function languageName(codeOrName: string): string {
  const value = codeOrName.trim();
  const normalized = value.toLowerCase();
  const names: Record<string, string> = {
    pt: "Portuguese",
    "pt-br": "Portuguese",
    pt_br: "Portuguese",
    portuguese: "Portuguese",
    en: "English",
    english: "English",
    es: "Spanish",
    spanish: "Spanish",
    fr: "French",
    french: "French",
    de: "German",
    german: "German",
    it: "Italian",
    italian: "Italian",
    unknown: "English",
  };
  return names[normalized] ?? (value || "English");
}

async function enrichContactEmails(job: JobPosting): Promise<void> {
  const emails = chooseContactEmail(job)
    ? [chooseContactEmail(job)!, ...(job.contactEmails ?? [])]
    : job.contactEmails ?? [];
  let contactEmails = extractContactEmails(
    emails,
    job.contactEmail ?? "",
    job.description,
    job.raw,
    job.url,
    job.applyUrl,
  );

  if (!contactEmails.length && job.url) {
    try {
      const html = await fetchText(job.url, { timeoutMs: 20_000 });
      contactEmails = extractContactEmails(html, job.url);
    } catch (error) {
      console.warn(
        `Contact discovery failed for ${job.url}: ${formatError(error)}`,
      );
    }
  }

  job.contactEmails = contactEmails;
  job.contactEmail = contactEmails[0];
}

function chooseContactEmail(job: JobPosting): string | undefined {
  const emails = extractContactEmails(
    job.contactEmails ?? [],
    job.contactEmail ?? "",
    job.description,
    job.applyUrl,
    job.url,
  );
  return emails[0];
}

/**
 * Email subject: `"<job title> - <candidate name>"`.
 * The name comes from the CV-derived profile (`profile.name`, never
 * hard-coded); without a name the subject is just the job title.
 */
export function buildSubject(
  job: JobPosting,
  profile: CandidateProfile,
): string {
  const title = job.title.trim();
  const name = profile.name?.trim() ?? "";
  return name ? `${title} - ${name}` : title;
}

function formatDailySummary(result: DailyRoutineResult): string {
  return [
    "📋 Rotina diária de vagas concluída",
    `Vagas lidas: ${result.scraped}`,
    `Novas: ${result.newJobs}`,
    `Já vistas: ${result.alreadySeen}`,
    `Avaliadas: ${result.evaluated}`,
    `Com email de contato: ${result.matched}`,
    `Enviadas para SQS: ${result.queued}`,
    `Sem email público: ${result.skippedNoContact}`,
    `Falhas: ${result.failed}`,
    `Vagas antigas removidas: ${result.prunedOldJobs}`,
    result.keywords.length
      ? `Keywords: ${result.keywords.slice(0, 10).join(", ")}`
      : "Keywords: (perfil vazio)",
  ].join("\n");
}

function stringArray(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return typeof value === "string" && value.trim() ? [value.trim()] : [];
  }
  return value.map((item) => cleanText(item)).filter(Boolean);
}

function uniqStrings(values: string[]): string[] {
  const seen = new Set<string>();
  return values.map(cleanText).filter((value) => {
    const key = value.toLowerCase();
    if (!value || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function clampNumber(value: unknown, min: number, max: number): number {
  const parsed = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(parsed)) return min;
  return Math.max(min, Math.min(max, parsed));
}

function formatError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
