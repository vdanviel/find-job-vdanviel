import type { JobPosting, RawJobInput, ScraperQuery } from "./types.ts";
import { makeJobs } from "./job.ts";
import { extractContactEmails } from "./contactExtractor.ts";
import { queryVariants } from "./htmlListing.ts";
import { fetchJson, queryUrl } from "../utils/http.ts";
import { cleanText, stripHtml } from "../utils/text.ts";
import { getEnv } from "../config/env.ts";

/**
 * Source type: API (REST/JSON) — Adzuna job search.
 *
 * Docs: https://developer.adzuna.com/overview and /docs/search.
 * Auth: free `app_id` + `app_key` passed as query params on every request
 * (register at developer.adzuna.com). The country is a path segment
 * (`/jobs/{country}/search/{page}`); Brazil is `/br`. Free-tier limits are
 * per account and not published by Adzuna — HTTP 429s are retried by
 * `fetchJson`. Descriptions returned by search are snippets only.
 * Disabled (returns []) unless ADZUNA_APP_ID and ADZUNA_APP_KEY are set.
 * Optional: ADZUNA_COUNTRY (default "br"), ADZUNA_WHERE (fixed location,
 * e.g. "United States", overriding the query location).
 */
const ADZUNA_API = "https://api.adzuna.com/v1/api/jobs";

export function normalizeAdzunaJob(raw: unknown): RawJobInput | null {
  if (!isRecord(raw)) return null;
  const title = cleanText(raw.title);
  const url = cleanText(raw.redirect_url) || cleanText(raw.redirectUrl) ||
    cleanText(raw.url);
  if (!title || !url) return null;

  const company = isRecord(raw.company)
    ? cleanText(raw.company.display_name)
    : cleanText(raw.company);
  const location = isRecord(raw.location)
    ? cleanText(raw.location.display_name)
    : cleanText(raw.location);
  const area = isRecord(raw.location) && Array.isArray(raw.location.area)
    ? raw.location.area.map((value) => cleanText(value)).filter(Boolean)
    : [];
  const category = isRecord(raw.category)
    ? cleanText(raw.category.label)
    : cleanText(raw.category);
  const description = stripHtml(cleanText(raw.description));

  return {
    source: "adzuna",
    sourceId: cleanText(raw.id),
    title,
    company: company || undefined,
    description,
    url,
    applyUrl: url,
    contactEmails: extractContactEmails(description, raw),
    location: location || undefined,
    country: adzunaCountry(area[0]),
    remote: /remote|remoto/i.test(`${location} ${title}`) || undefined,
    postedAt: cleanText(raw.created) || undefined,
    tags: [
      category,
      cleanText(raw.contract_type),
      cleanText(raw.contract_time),
    ].filter(Boolean),
    raw,
  };
}

/**
 * Fixed `where` override: ADZUNA_WHERE wins over the query location (e.g.
 * "United States" with ADZUNA_COUNTRY=us to always search the whole US
 * market). Note Adzuna does not accept "Remote" as a place (returns 0 jobs).
 */
export function adzunaWhere(query: ScraperQuery): string | undefined {
  const fixed = cleanText(getEnv("ADZUNA_WHERE"));
  if (fixed) return fixed;
  return cleanText(query.location) || undefined;
}

export async function scrapeAdzuna(
  query: ScraperQuery,
): Promise<JobPosting[]> {
  const appId = getEnv("ADZUNA_APP_ID");
  const appKey = getEnv("ADZUNA_APP_KEY");
  if (!appId || !appKey) return [];

  const limit = Math.max(1, Math.min(query.limit ?? 50, 50));
  const countryValue = getEnv("ADZUNA_COUNTRY", "br").toLowerCase();
  const country = /^[a-z]{2}$/.test(countryValue) ? countryValue : "br";
  const keyword = queryVariants(query, 1)[0] ?? "";
  const url = queryUrl(`${ADZUNA_API}/${country}/search/1`, {
    app_id: appId,
    app_key: appKey,
    what: keyword || undefined,
    where: adzunaWhere(query),
    results_per_page: limit,
    sort_by: "date",
    "content-type": "application/json",
  });

  try {
    const response = await fetchJson<{ results?: unknown[] }>(url, {});
    const rawJobs = (Array.isArray(response.results) ? response.results : [])
      .map(normalizeAdzunaJob)
      .filter((job): job is RawJobInput => job !== null)
      .slice(0, limit);
    return await makeJobs(rawJobs);
  } catch (error) {
    console.warn(`[adzuna] ${formatError(error)}`);
    return [];
  }
}

function adzunaCountry(areaFirst?: string): string | undefined {
  if (!areaFirst) return undefined;
  const map: Record<string, string> = {
    br: "Brazil",
    gb: "UK",
    uk: "UK",
    us: "USA",
  };
  return map[areaFirst.toLowerCase()] ?? areaFirst;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function formatError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
