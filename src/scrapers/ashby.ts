import type { JobPosting, RawJobInput, ScraperQuery } from "./types.ts";
import { mapWithConcurrency, scraperConcurrency } from "./concurrency.ts";
import { makeJobs } from "./job.ts";
import { extractContactEmails } from "./contactExtractor.ts";
import { fetchJson } from "../utils/http.ts";
import { cleanText, stripHtml } from "../utils/text.ts";
import { getList } from "../config/env.ts";

const ASHBY_API = "https://api.ashbyhq.com/posting-api/job-board";

/**
 * Curated defaults, validated live 2026-12-10 (each returned >0 jobs).
 * Dropped: mercury (0 jobs), vercel (0 jobs). `ASHBY_BOARDS` overrides this.
 */
export const DEFAULT_ASHBY_BOARDS = [
  "ashby",
  "openai",
  "ramp",
  "linear",
  "notion",
  "perplexity",
  "supabase",
  "replit",
];

export function normalizeAshbyJob(
  raw: unknown,
  company: string,
): RawJobInput | null {
  if (!isRecord(raw)) return null;
  const title = cleanText(raw.title);
  const url = cleanText(raw.jobUrl) || cleanText(raw.applyUrl);
  if (!title || !url) return null;

  const location = ashbyLocation(raw);
  const workplaceType = cleanText(raw.workplaceType);
  const descriptionHtml = cleanText(raw.descriptionHtml);
  const description = descriptionHtml
    ? stripHtml(descriptionHtml)
    : stripHtml(raw.descriptionPlain ?? "");

  return {
    source: "ashby",
    sourceId: cleanText(raw.id),
    title,
    company: cleanText(company) || undefined,
    description,
    url,
    applyUrl: cleanText(raw.applyUrl) || url,
    contactEmails: extractContactEmails(description, raw),
    location: location || undefined,
    remote: raw.isRemote === true ||
      workplaceType.toLowerCase() === "remote" ||
      /remote/i.test(location),
    postedAt: cleanText(raw.publishedAt) || undefined,
    tags: [
      cleanText(raw.department),
      cleanText(raw.team),
      cleanText(raw.employmentType),
      workplaceType,
    ].filter(Boolean),
    raw,
  };
}

function ashbyLocation(raw: Record<string, unknown>): string {
  const primary = cleanText(raw.location);
  if (primary) return primary;
  if (Array.isArray(raw.secondaryLocations)) {
    for (const entry of raw.secondaryLocations) {
      if (isRecord(entry)) {
        const loc = cleanText(entry.location);
        if (loc) return loc;
      }
    }
  }
  return "";
}

export async function scrapeAshby(
  query: ScraperQuery,
): Promise<JobPosting[]> {
  const limit = Math.max(1, Math.min(query.limit ?? 50, 100));
  const envBoards = getList("ASHBY_BOARDS")
    .map((value) => value.trim())
    .filter(Boolean);
  const boards = envBoards.length ? envBoards : DEFAULT_ASHBY_BOARDS;
  const perBoard = Math.max(1, Math.ceil(limit / boards.length));

  const settled = await mapWithConcurrency(
    boards,
    scraperConcurrency(),
    (board) => scrapeBoard(board, query, perBoard),
  );
  const jobs = settled.flatMap((result) =>
    result.status === "fulfilled" ? result.value : []
  );
  return jobs.slice(0, limit);
}

async function scrapeBoard(
  board: string,
  query: ScraperQuery,
  perBoard: number,
): Promise<JobPosting[]> {
  try {
    const url = `${ASHBY_API}/${
      encodeURIComponent(board)
    }?includeCompensation=true`;
    const payload = await fetchJson<unknown>(url);
    if (!isRecord(payload) || !Array.isArray(payload.jobs)) return [];
    const rawJobs = payload.jobs
      .map((raw) => normalizeAshbyJob(raw, board))
      .filter((job): job is RawJobInput => job !== null);
    const jobs = await makeJobs(rawJobs);
    return filterKeywords(jobs, query).slice(0, perBoard);
  } catch (error) {
    console.warn(`[ashby] board ${board} failed: ${formatError(error)}`);
    return [];
  }
}

function filterKeywords(jobs: JobPosting[], query: ScraperQuery): JobPosting[] {
  const keywords = [...(query.keywords ?? []), query.query ?? ""].join(" ")
    .toLowerCase().trim();
  if (!keywords) return jobs;
  const terms = keywords.split(/[^a-z0-9+#.-]+/i).filter((term) =>
    term.length > 2
  ).slice(0, 10);
  if (!terms.length) return jobs;
  const matching = jobs.filter((job) => {
    const haystack = `${job.title} ${job.company ?? ""} ${job.description} ${
      (job.tags ?? []).join(" ")
    }`.toLowerCase();
    return terms.some((term) => haystack.includes(term.toLowerCase()));
  });
  return matching.length ? matching : jobs;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function formatError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
