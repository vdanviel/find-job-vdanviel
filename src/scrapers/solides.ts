import type { JobPosting, RawJobInput, ScraperQuery } from "./types.ts";
import { queryVariants, scrapeLinkedJobs } from "./htmlListing.ts";
import { makeJobs } from "./job.ts";
import { fetchJson, queryUrl } from "../utils/http.ts";
import { cleanText, stripHtml } from "../utils/text.ts";
import { extractContactEmails } from "./contactExtractor.ts";

const BASE_URL = "https://vagas.solides.com.br";

/**
 * Only the root listing works in production: `/vagas?search=` and
 * `/jobs?search=` return 404 noise. Keep the fallback to the root URL
 * (with `?search=` when a keyword is present) after the API attempt.
 */
export function solidesListingUrls(keyword: string): string[] {
  const trimmed = keyword.trim();
  return trimmed ? [queryUrl(BASE_URL, { search: trimmed })] : [BASE_URL];
}

export async function scrapeSolides(
  query: ScraperQuery,
): Promise<JobPosting[]> {
  const limit = Math.max(1, Math.min(query.limit ?? 30, 50));
  const keyword = queryVariants(query, 1)[0] ?? "";

  const apiJobs = await trySolidesAPI(keyword, limit);
  if (apiJobs.length) return apiJobs.slice(0, limit);

  const listingUrls = solidesListingUrls(keyword);

  return await scrapeLinkedJobs({
    source: "solides",
    listingUrls,
    // Require a detail segment after the listing prefix so bare listing
    // links (/vagas, /jobs) are not mistaken for specific postings.
    linkMatcher:
      /\/(vaga|vagas|job|jobs|oportunidade|careers?|positions?)(?:\/[^/\s?#]+|[-_][^/\s?#]+)/i,
    query: query.query,
    limit,
    country: "Brazil",
  });
}

async function trySolidesAPI(
  keyword: string,
  limit: number,
): Promise<JobPosting[]> {
  const apiURLs = [
    queryUrl(`${BASE_URL}/api/v1/jobs`, {
      search: keyword || undefined,
      page: 1,
      perPage: limit,
    }),
    queryUrl(`${BASE_URL}/api/jobs`, {
      search: keyword || undefined,
      page: 1,
      limit,
    }),
    queryUrl(`${BASE_URL}/api/v1/jobs`, {
      query: keyword || undefined,
      page: 1,
      limit,
    }),
  ];

  for (const url of apiURLs) {
    try {
      const response = await fetchJson<unknown>(url);
      const jobs = extractJobs(response).map(normalizeSolidesJob).filter(
        Boolean,
      ) as RawJobInput[];
      if (jobs.length) return await makeJobs(jobs);
    } catch {
      // Try next known public endpoint, then fall back to public listing.
    }
  }
  return [];
}

function extractJobs(response: unknown): Record<string, unknown>[] {
  if (Array.isArray(response)) return response.filter(isRecord);
  if (!isRecord(response)) return [];
  for (const key of ["data", "jobs", "results", "items", "content"]) {
    const value = response[key];
    if (Array.isArray(value)) return value.filter(isRecord);
    if (isRecord(value)) {
      const nested = extractJobs(value);
      if (nested.length) return nested;
    }
  }
  return [];
}

function normalizeSolidesJob(job: Record<string, unknown>): RawJobInput | null {
  const title = cleanText(
    job.title ?? job.name ?? job.jobTitle ?? job.position ?? job.role,
  );
  const url = cleanText(
    job.url ?? job.jobUrl ?? job.link ?? job.applyUrl ?? job.publicUrl,
  );
  if (!title || !url) return null;
  const description = stripHtml(
    job.description ?? job.jobDescription ?? job.details ?? job.about ?? "",
  );
  return {
    source: "solides",
    sourceId: cleanText(job.id ?? job.code ?? job.slug),
    title,
    company: cleanText(
      job.company ?? job.companyName ?? job.organization ?? job.employer,
    ),
    description,
    url: url.startsWith("http") ? url : new URL(url, BASE_URL).toString(),
    contactEmails: extractContactEmails(description, job),
    location: cleanText(job.location ?? job.city ?? job.address),
    country: "Brazil",
    remote: job.remote === true ||
      /remoto|remote/i.test(cleanText(job.workplaceType ?? job.workModel)),
    postedAt: cleanText(job.publishedAt ?? job.createdAt ?? job.date),
    raw: job,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
