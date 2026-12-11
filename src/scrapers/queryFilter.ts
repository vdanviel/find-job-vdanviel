import type { JobPosting } from "./types.ts";

/**
 * Literal term filtering for explicit searches (e.g. `/positions Javascript`).
 *
 * Scrapers receive the term inside a much larger keyword pool built from the
 * candidate profile, and most of them match with OR semantics over that pool
 * (or fall back to unfiltered results), so the term alone never constrained
 * the returned jobs. These helpers centralize the check: a job only passes
 * when at least one significant query token appears in its title, seniority,
 * tags or description.
 */

const GENERIC_QUERY_TERMS = new Set([
  // Listing/board words that say nothing about the job itself.
  "vaga",
  "vagas",
  "job",
  "jobs",
  "employment",
  "opportunity",
  "opportunities",
  "position",
  "positions",
  "career",
  "careers",
  // Function words in Portuguese/English search phrases ("vagas de ...").
  "a",
  "o",
  "e",
  "em",
  "no",
  "na",
  "nos",
  "nas",
  "de",
  "da",
  "do",
  "das",
  "dos",
  "para",
  "com",
  "sem",
  "por",
  "pelo",
  "pela",
  "um",
  "uma",
  "uns",
  "umas",
  "the",
  "and",
  "or",
  "for",
  "with",
  "of",
  "to",
  "in",
  "on",
  "at",
]);

const QUERY_TERM_ALIASES: Record<string, string> = {
  javascript: "js",
  js: "javascript",
  typescript: "ts",
  ts: "typescript",
};

function normalizeSearchText(text: string): string {
  return text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
}

function tokenizeSearchText(text: string): string[] {
  return normalizeSearchText(text).match(/[a-z0-9+#]+(?:\.[a-z0-9]+)*/g) ??
    [];
}

/**
 * Significant tokens of an explicit search query, accent-insensitive and
 * expanded with common abbreviations (javascript <-> js, typescript <-> ts).
 * Generic listing/function words are dropped; an empty result means "no
 * literal filter" (e.g. a bare `/positions` with no term).
 */
export function querySearchTerms(query: string | undefined): string[] {
  if (!query?.trim()) return [];
  const terms = tokenizeSearchText(query)
    .filter((term) => term.length > 1 && !GENERIC_QUERY_TERMS.has(term))
    .slice(0, 10);
  const aliases = terms
    .map((term) => QUERY_TERM_ALIASES[term])
    .filter((term): term is string => Boolean(term));
  return [...new Set([...terms, ...aliases])];
}

function jobMatchesTerms(job: JobPosting, terms: string[]): boolean {
  if (!terms.length) return true;
  const haystack = new Set(
    tokenizeSearchText(
      `${job.title} ${job.seniority ?? ""} ${
        (job.tags ?? []).join(" ")
      } ${job.description}`,
    ),
  );
  return terms.some((term) => haystack.has(term));
}

/** True when the job mentions at least one significant query token. */
export function jobMatchesQueryTerms(
  job: JobPosting,
  query: string | undefined,
): boolean {
  return jobMatchesTerms(job, querySearchTerms(query));
}

/**
 * Keep only jobs mentioning a significant query token. Returns the input
 * untouched when the query has no significant tokens (bare profile search).
 */
export function filterJobsByQueryTerms(
  jobs: JobPosting[],
  query: string | undefined,
): JobPosting[] {
  const terms = querySearchTerms(query);
  if (!terms.length) return jobs;
  return jobs.filter((job) => jobMatchesTerms(job, terms));
}
