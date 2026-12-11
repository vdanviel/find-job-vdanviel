import { makeJobs } from "./job.ts";
import type { JobPosting, ScraperQuery } from "./types.ts";
import type { RawJobInput } from "./types.ts";
import { extractContactEmails } from "./contactExtractor.ts";
import { queryUrl } from "../utils/http.ts";
import { fetchJson } from "../utils/http.ts";
import { cleanText, stripHtml } from "../utils/text.ts";
import { queryVariants } from "./htmlListing.ts";

const GUPY_API = "https://portal.gupy.io/api/job-search/jobs";

interface GupyResponse {
  data?: unknown[];
  jobs?: unknown[];
  results?: unknown[];
  [key: string]: unknown;
}

export async function scrapeGupy(query: ScraperQuery): Promise<JobPosting[]> {
  const limit = Math.max(1, Math.min(query.limit ?? 30, 100));
  const keywords = queryVariants(query, 4);
  const searchTerms = keywords.length ? keywords : [""];
  const perKeyword = Math.max(1, Math.ceil(limit / searchTerms.length));
  const rawJobs: RawJobInput[] = [];

  for (const keyword of searchTerms) {
    try {
      const url = queryUrl(GUPY_API, {
        jobName: keyword || undefined,
        limit: perKeyword,
        offset: 0,
      });
      const response = await fetchJson<unknown>(url, {
        headers: { Referer: "https://portal.gupy.io/" },
      });
      rawJobs.push(
        ...extractGupyJobs(response).map((job) => normalizeGupyJob(job)).filter(
          Boolean,
        ) as RawJobInput[],
      );
      if (rawJobs.length >= limit) break;
    } catch (error) {
      console.warn(
        `[gupy] search failed for ${keyword || "all"}: ${formatError(error)}`,
      );
    }
  }

  return (await makeJobs(rawJobs)).slice(0, limit);
}

export function extractGupyJobs(response: unknown): Record<string, unknown>[] {
  if (Array.isArray(response)) return response.filter(isRecord);
  if (!isRecord(response)) return [];
  const typed = response as GupyResponse;
  for (const key of ["data", "jobs", "results"]) {
    const value = typed[key];
    if (Array.isArray(value)) return value.filter(isRecord);
  }
  return [];
}

function normalizeGupyJob(job: Record<string, unknown>): RawJobInput | null {
  const title = cleanText(job.name ?? job.title ?? job.jobName ?? job.jobTitle);
  const id = cleanText(job.id ?? job.jobId);
  const company = cleanText(
    job.companyName ?? job.careerPageName ?? job.company ?? job.organization,
  );
  const description = stripHtml(
    job.description ?? job.jobDescription ?? job.responsibilities ?? "",
  );
  // No careerPageUrl fallback: a company career page is a listing, not a
  // specific posting — jobs without their own URL are dropped below.
  const url = cleanText(
    job.jobUrl ?? job.jobURL ?? job.url ?? job.applicationUrl ?? job.applyUrl,
  );
  if (!title || !url) return null;

  const city = cleanText(job.city);
  const state = cleanText(job.state ?? job.stateCode);
  const country = cleanText(job.country ?? job.countryName ?? "Brazil");
  const workplaceType = cleanText(
    job.workplaceType ?? job.workplace ?? job.remoteType,
  ).toLowerCase();
  const remote = job.isRemote === true ||
    /remote|remoto|remota/.test(workplaceType);

  return {
    source: "gupy",
    sourceId: id || undefined,
    title,
    company: company || undefined,
    description,
    url,
    applyUrl:
      cleanText(job.applicationUrl ?? job.applyUrl ?? job.jobUrl ?? job.url) ||
      undefined,
    contactEmails: [
      ...extractContactEmails(description, job),
      ...[
        job.email,
        job.recruiterEmail,
        job.recruitmentEmail,
        job.hrEmail,
        job.contactEmail,
      ]
        .map((value) => cleanText(value))
        .filter(Boolean),
    ],
    location: [city, state, country].filter(Boolean).join(", ") ||
      cleanText(job.location),
    country,
    remote,
    seniority: cleanText(job.seniority ?? job.careerLevel ?? job.level),
    postedAt: cleanText(
      job.publishedDate ?? job.publishedAt ?? job.createdAt ?? job.creationDate,
    ),
    tags: Array.isArray(job.tags) ? job.tags.map(cleanText) : undefined,
    raw: job,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function formatError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
