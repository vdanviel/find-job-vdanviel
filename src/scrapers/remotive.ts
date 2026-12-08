import type { JobPosting, RawJobInput, ScraperQuery } from "./types.ts";
import { makeJobs } from "./job.ts";
import { extractContactEmails } from "./contactExtractor.ts";
import { queryVariants } from "./htmlListing.ts";
import { fetchJson, queryUrl } from "../utils/http.ts";
import { cleanText, stripHtml } from "../utils/text.ts";

const REMOTIVE_API = "https://remotive.com/api/remote-jobs";

interface RemotiveJob {
  id?: number | string;
  url?: string;
  title?: string;
  company_name?: string;
  category?: string;
  tags?: string[];
  job_type?: string;
  publication_date?: string;
  candidate_required_location?: string;
  salary?: string;
  description?: string;
}

export async function scrapeRemotive(
  query: ScraperQuery,
): Promise<JobPosting[]> {
  const limit = Math.max(1, Math.min(query.limit ?? 50, 100));
  const keyword = queryVariants(query, 1)[0] ?? "";
  const url = queryUrl(REMOTIVE_API, { search: keyword || undefined, limit });

  try {
    const response = await fetchJson<{ jobs?: RemotiveJob[] }>(url, {
      timeoutMs: 30_000,
    });
    const rawJobs: RawJobInput[] = (response.jobs ?? []).slice(0, limit).map((
      job,
    ) => ({
      source: "remotive",
      sourceId: cleanText(job.id),
      title: cleanText(job.title),
      company: cleanText(job.company_name),
      description: stripHtml(job.description ?? ""),
      url: cleanText(job.url),
      contactEmails: extractContactEmails(job.description ?? "", job),
      location: cleanText(job.candidate_required_location),
      country: inferCountry(job.candidate_required_location),
      remote: true,
      postedAt: job.publication_date,
      tags: [
        ...(job.tags ?? []),
        cleanText(job.category),
        cleanText(job.job_type),
      ].filter(Boolean),
      raw: job,
    }));
    return await makeJobs(rawJobs);
  } catch (error) {
    console.warn(`[remotive] ${formatError(error)}`);
    return [];
  }
}

function inferCountry(location?: string): string | undefined {
  if (!location) return undefined;
  if (/brazil|brasil/i.test(location)) return "Brazil";
  if (/worldwide|anywhere|global/i.test(location)) return "Worldwide";
  return undefined;
}

function formatError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
