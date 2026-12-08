import type { JobPosting, RawJobInput, ScraperQuery } from "./types.ts";
import { makeJobs } from "./job.ts";
import { extractContactEmails } from "./contactExtractor.ts";
import { fetchJson } from "../utils/http.ts";
import { cleanText, stripHtml } from "../utils/text.ts";

const REMOTEOK_API = "https://remoteok.com/api";

interface RemoteOKJob {
  id?: number | string;
  slug?: string;
  position?: string;
  company?: string;
  tags?: string[];
  description?: string;
  location?: string;
  date?: string;
  epoch?: number;
  url?: string;
  apply_url?: string;
  salary_min?: number;
  salary_max?: number;
  legal?: string;
}

export async function scrapeRemoteOK(
  query: ScraperQuery,
): Promise<JobPosting[]> {
  const limit = Math.max(1, Math.min(query.limit ?? 50, 100));
  try {
    const response = await fetchJson<Array<RemoteOKJob | { legal: string }>>(
      REMOTEOK_API,
      { timeoutMs: 30_000 },
    );
    const rawJobs: RawJobInput[] = response
      .filter((item): item is RemoteOKJob =>
        !("legal" in item && Object.keys(item).length === 1)
      )
      .filter((job) => "position" in job || "url" in job || "apply_url" in job)
      .slice(0, limit * 3)
      .map((job) => ({
        source: "remoteok",
        sourceId: cleanText(job.id ?? job.slug),
        title: cleanText(job.position),
        company: cleanText(job.company),
        description: stripHtml(job.description ?? ""),
        url: cleanText(job.url ?? job.apply_url),
        applyUrl: cleanText(job.apply_url ?? job.url),
        contactEmails: extractContactEmails(job.description ?? "", job),
        location: cleanText(job.location) || "Remote",
        remote: true,
        postedAt: job.date ?? job.epoch,
        tags: job.tags ?? [],
        raw: job,
      }));

    const jobs = await makeJobs(rawJobs);
    return filterKeywords(jobs, query).slice(0, limit);
  } catch (error) {
    console.warn(`[remoteok] ${formatError(error)}`);
    return [];
  }
}

function filterKeywords(jobs: JobPosting[], query: ScraperQuery): JobPosting[] {
  const raw = [...(query.keywords ?? []), query.query ?? ""].join(" ")
    .toLowerCase().trim();
  if (!raw) return jobs;
  const terms = raw.split(/[^a-z0-9+#.-]+/i).filter((term) => term.length > 2)
    .slice(0, 10);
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
