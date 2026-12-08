import type { JobPosting, RawJobInput, ScraperQuery } from "./types.ts";
import { makeJobs } from "./job.ts";
import { extractContactEmails } from "./contactExtractor.ts";
import { fetchJson } from "../utils/http.ts";
import { cleanText, stripHtml } from "../utils/text.ts";

const ARBEITNOW_API = "https://www.arbeitnow.com/api/job-board-api";

interface ArbeitnowJob {
  slug?: string;
  company_name?: string;
  title?: string;
  description?: string;
  remote?: boolean;
  url?: string;
  tags?: string[];
  job_types?: string[];
  location?: string;
  created_at?: number | string;
}

export async function scrapeArbeitnow(
  query: ScraperQuery,
): Promise<JobPosting[]> {
  const limit = Math.max(1, Math.min(query.limit ?? 50, 100));
  try {
    const response = await fetchJson<{ data?: ArbeitnowJob[] }>(ARBEITNOW_API, {
      timeoutMs: 30_000,
    });
    const rawJobs: RawJobInput[] = (response.data ?? []).slice(0, limit * 3)
      .map((job) => ({
        source: "arbeitnow",
        sourceId: cleanText(job.slug),
        title: cleanText(job.title),
        company: cleanText(job.company_name),
        description: stripHtml(job.description ?? ""),
        url: cleanText(job.url),
        contactEmails: extractContactEmails(job.description ?? "", job),
        location: cleanText(job.location),
        remote: job.remote === true,
        postedAt: job.created_at,
        tags: [...(job.tags ?? []), ...(job.job_types ?? [])],
        raw: job,
      }));
    const jobs = await makeJobs(rawJobs);
    return filterKeywords(jobs, query).slice(0, limit);
  } catch (error) {
    console.warn(`[arbeitnow] ${formatError(error)}`);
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

function formatError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
