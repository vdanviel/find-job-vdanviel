import type { JobPosting, RawJobInput, ScraperQuery } from "./types.ts";
import { makeJobs } from "./job.ts";
import { extractContactEmails } from "./contactExtractor.ts";
import { fetchJson } from "../utils/http.ts";
import { cleanText, stripHtml } from "../utils/text.ts";

const WORKINGNOMADS_API = "https://www.workingnomads.com/api/exposed_jobs/";

/**
 * Public feed, validated live 2026-12-10 (no auth). The endpoint ignores
 * every query/pagination param and returns a bare array covering roughly
 * the last month, so keywords are filtered locally over
 * title/company/tags/description.
 */
export function normalizeWorkingNomadsJob(
  raw: unknown,
): RawJobInput | null {
  if (!isRecord(raw)) return null;
  const title = cleanText(raw.title);
  const url = cleanText(raw.url);
  if (!title || !url) return null;

  const description = stripHtml(cleanText(raw.description));
  const tags = cleanText(raw.tags)
    .split(",")
    .map((tag) => cleanText(tag))
    .filter(Boolean);

  return {
    source: "working-nomads",
    sourceId: url.match(/\/job\/go\/(\d+)\//)?.[1] || url,
    title,
    company: cleanText(raw.company_name) || cleanText(raw.company) ||
      undefined,
    description,
    url,
    applyUrl: url,
    contactEmails: extractContactEmails(description, raw),
    location: cleanText(raw.location) || "Remote",
    remote: true,
    postedAt: cleanText(raw.pub_date) || undefined,
    tags: [cleanText(raw.category_name), ...tags].filter(Boolean),
    raw,
  };
}

export async function scrapeWorkingNomads(
  query: ScraperQuery,
): Promise<JobPosting[]> {
  const limit = Math.max(1, Math.min(query.limit ?? 50, 100));
  try {
    const payload = await fetchJson<unknown>(WORKINGNOMADS_API, {
      timeoutMs: 30_000,
    });
    if (!Array.isArray(payload)) return [];
    const rawJobs = payload
      .slice(0, limit * 3)
      .map((job) => normalizeWorkingNomadsJob(job))
      .filter((job): job is RawJobInput => job !== null);
    const jobs = await makeJobs(rawJobs);
    return filterKeywords(jobs, query).slice(0, limit);
  } catch (error) {
    console.warn(`[working-nomads] ${formatError(error)}`);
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
