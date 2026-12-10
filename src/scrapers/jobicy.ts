import type { JobPosting, RawJobInput, ScraperQuery } from "./types.ts";
import { makeJobs } from "./job.ts";
import { extractContactEmails } from "./contactExtractor.ts";
import { queryVariants } from "./htmlListing.ts";
import { fetchJson, queryUrl } from "../utils/http.ts";
import { cleanText, stripHtml } from "../utils/text.ts";

const JOBICY_API = "https://jobicy.com/api/v2/remote-jobs";

interface JobicyJob {
  id?: number | string;
  url?: string;
  jobTitle?: string;
  companyName?: string;
  jobIndustry?: string[] | string;
  jobType?: string[] | string;
  jobGeo?: string;
  jobLevel?: string;
  jobExcerpt?: string;
  jobDescription?: string;
  pubDate?: string;
  salaryMin?: number;
  salaryMax?: number;
  salaryCurrency?: string;
}

/**
 * Jobicy's `tag` filter matches single tags only: a phrase keyword
 * (e.g. "vagas compatíveis com meu perfil") returns jobCount 0, poisoning
 * the pool. Use the keyword as a tag only when it is a single token.
 */
export function jobicyTag(keyword: string): string | undefined {
  const trimmed = keyword.trim();
  if (!trimmed || /\s/.test(trimmed)) return undefined;
  return trimmed;
}

export async function scrapeJobicy(query: ScraperQuery): Promise<JobPosting[]> {
  const limit = Math.max(1, Math.min(query.limit ?? 50, 100));
  const keyword = queryVariants(query, 1)[0] ?? "";
  // Fetch a healthy pool and score locally rather than narrowing too early.
  const url = queryUrl(JOBICY_API, {
    count: Math.max(limit, 50),
    tag: jobicyTag(keyword),
  });

  try {
    const response = await fetchJson<{ jobs?: JobicyJob[] }>(url, {
      timeoutMs: 30_000,
    });
    const rawJobs: RawJobInput[] = (response.jobs ?? []).slice(0, limit).map((
      job,
    ) => ({
      source: "jobicy",
      sourceId: cleanText(job.id),
      title: cleanText(job.jobTitle),
      company: cleanText(job.companyName),
      description: stripHtml(job.jobDescription ?? job.jobExcerpt ?? ""),
      url: cleanText(job.url),
      contactEmails: extractContactEmails(
        job.jobDescription ?? "",
        job.jobExcerpt ?? "",
        job,
      ),
      location: cleanText(job.jobGeo),
      remote: true,
      seniority: cleanText(job.jobLevel),
      postedAt: job.pubDate,
      tags: [
        ...arrayOf(job.jobIndustry),
        ...arrayOf(job.jobType),
      ],
      raw: job,
    }));
    return await makeJobs(rawJobs);
  } catch (error) {
    console.warn(`[jobicy] ${formatError(error)}`);
    return [];
  }
}

function arrayOf(value: string[] | string | undefined): string[] {
  if (Array.isArray(value)) return value.map(cleanText).filter(Boolean);
  return value ? [cleanText(value)] : [];
}

function formatError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
