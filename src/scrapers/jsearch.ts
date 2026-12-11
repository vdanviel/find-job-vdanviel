import type { JobPosting, RawJobInput, ScraperQuery } from "./types.ts";
import { makeJobs } from "./job.ts";
import { extractContactEmails } from "./contactExtractor.ts";
import { queryVariants } from "./htmlListing.ts";
import { fetchJson, queryUrl } from "../utils/http.ts";
import { cleanText, stripHtml } from "../utils/text.ts";
import { getEnv } from "../config/env.ts";

/**
 * Source type: API (REST/JSON) — JSearch via RapidAPI (OpenWeb Ninja),
 * aggregating Google for Jobs listings (LinkedIn, Indeed, Glassdoor, …).
 *
 * Docs: https://rapidapi.com/letscrape-6bRBa3QguO5/api/jsearch/details.
 * Auth: `X-RapidAPI-Key` + `X-RapidAPI-Host: jsearch.p.rapidapi.com` headers
 * on `GET /search-v2` (the legacy `/search` route now returns 404; v2 wraps
 * results in `data: { jobs: [...], cursor }` and takes `country` separately).
 * The RapidAPI Basic (free) plan allows 200 requests/month, so this connector
 * makes exactly ONE request per search (`num_pages=1`, a single keyword
 * variant) — never fan out keywords here.
 * Disabled (returns []) unless JSEARCH_API_KEY (or RAPIDAPI_KEY) is set.
 * Optional: JSEARCH_COUNTRY (ISO market code, e.g. "br"); otherwise inferred
 * from the query location/language, omitted when unknown.
 */
const JSEARCH_API = "https://jsearch.p.rapidapi.com/search-v2";
const JSEARCH_HOST = "jsearch.p.rapidapi.com";

export function normalizeJSearchJob(raw: unknown): RawJobInput | null {
  if (!isRecord(raw)) return null;
  const title = cleanText(raw.job_title) || cleanText(raw.title);
  const applyUrl = cleanText(raw.job_apply_link) ||
    cleanText(raw.job_applyLink) || cleanText(raw.applyUrl);
  const url = cleanText(raw.job_job_url) || cleanText(raw.job_url) ||
    cleanText(raw.url) || applyUrl;
  if (!title || !url) return null;

  const description = stripHtml(
    cleanText(raw.job_description) || cleanText(raw.description),
  );
  const location = [
    cleanText(raw.job_city),
    cleanText(raw.job_state),
    cleanText(raw.job_country),
  ].filter(Boolean).join(", ");
  const remote = typeof raw.job_is_remote === "boolean"
    ? raw.job_is_remote
    : /remote|remoto/i.test(`${location} ${title}`) || undefined;
  const employmentType = Array.isArray(raw.job_employment_types)
    ? raw.job_employment_types.map((value) => cleanText(value))
    : [cleanText(raw.job_employment_type)];

  return {
    source: "jsearch",
    sourceId: cleanText(raw.job_id) || cleanText(raw.id),
    title,
    company: cleanText(raw.employer_name) || cleanText(raw.company_name) ||
      cleanText(raw.company) || undefined,
    description,
    url,
    applyUrl: applyUrl || url,
    contactEmails: extractContactEmails(description, raw),
    location: location || undefined,
    country: cleanText(raw.job_country) || undefined,
    remote,
    seniority: cleanText(raw.job_job_level) || undefined,
    postedAt: cleanText(raw.job_posted_at_datetime) ||
      cleanText(raw.job_posted_at) || undefined,
    tags: [cleanText(raw.job_publisher), ...employmentType].filter(Boolean),
    raw,
  };
}

/** ISO market for the v2 `country` param: env override, else br/pt, else none. */
export function jsearchCountry(query: ScraperQuery): string | undefined {
  const fromEnv = getEnv("JSEARCH_COUNTRY").trim().toLowerCase();
  if (/^[a-z]{2}$/.test(fromEnv)) return fromEnv;
  if (/brasil|brazil/i.test(cleanText(query.location))) return "br";
  if (/^pt/i.test(cleanText(query.language))) return "br";
  return undefined;
}

export async function scrapeJSearch(
  query: ScraperQuery,
): Promise<JobPosting[]> {
  const apiKey = getEnv("JSEARCH_API_KEY") || getEnv("RAPIDAPI_KEY");
  if (!apiKey) return [];

  const limit = Math.max(1, Math.min(query.limit ?? 50, 100));
  const keyword = queryVariants(query, 1)[0] ?? "";
  if (!keyword) return [];
  const location = cleanText(query.location);
  const searchQuery = location ? `${keyword} in ${location}` : keyword;
  const url = queryUrl(JSEARCH_API, {
    query: searchQuery,
    country: jsearchCountry(query),
    // One call per search: protects the 200 req/month free tier.
    num_pages: 1,
  });

  try {
    const response = await fetchJson<
      { data?: unknown[] | { jobs?: unknown[] } }
    >(url, {
      headers: {
        "X-RapidAPI-Key": apiKey,
        "X-RapidAPI-Host": JSEARCH_HOST,
      },
    });
    // v2 envelope is data:{jobs,cursor}; tolerate the legacy data:[...] too.
    const items = Array.isArray(response.data)
      ? response.data
      : Array.isArray(response.data?.jobs)
      ? response.data.jobs
      : [];
    const rawJobs = items
      .map(normalizeJSearchJob)
      .filter((job): job is RawJobInput => job !== null)
      .slice(0, limit);
    return await makeJobs(rawJobs);
  } catch (error) {
    console.warn(`[jsearch] ${formatError(error)}`);
    return [];
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function formatError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
