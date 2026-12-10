import type { JobPosting, RawJobInput, ScraperQuery } from "./types.ts";
import { makeJobs } from "./job.ts";
import { extractContactEmails } from "./contactExtractor.ts";
import { fetchJson, queryUrl } from "../utils/http.ts";
import { cleanText, stripHtml } from "../utils/text.ts";
import { queryVariants } from "./htmlListing.ts";

const GETONBRD_SEARCH = "https://www.getonbrd.com/api/v0/search/jobs";

/**
 * Public API v0, validated live 2026-12-10 (no auth):
 * `GET /api/v0/search/jobs?query={term}&per_page=100&expand[]=company`
 * returns a JSON:API payload (`data[].attributes`, `links.public_url`).
 * The legacy `/jobs.json` feed is dead (406) and `/api/v0/jobs` needs auth.
 */
export function normalizeGetOnBoardJob(raw: unknown): RawJobInput | null {
  if (!isRecord(raw)) return null;
  const attributes = isRecord(raw.attributes) ? raw.attributes : raw;
  const title = cleanText(attributes.title);
  const links = isRecord(raw.links) ? raw.links : {};
  const url = cleanText(links.public_url) || cleanText(attributes.url);
  if (!title || !url) return null;

  const companyData = isRecord(attributes.company)
    ? attributes.company.data
    : undefined;
  const companyName = isRecord(companyData) &&
      isRecord(companyData.attributes)
    ? cleanText(companyData.attributes.name)
    : "";
  const countries = Array.isArray(attributes.countries)
    ? attributes.countries.map((country) => cleanText(country)).filter(Boolean)
    : [];
  const location = [
    ...(Array.isArray(attributes.location_cities)
      ? attributes.location_cities.map((city) => cleanText(city))
      : []),
    ...(Array.isArray(attributes.location_regions)
      ? attributes.location_regions.map((region) => cleanText(region))
      : []),
  ].filter(Boolean).join(", ");
  const description = stripHtml(cleanText(attributes.description));
  const modality = cleanText(attributes.remote_modality) ||
    cleanText(attributes.modality);

  return {
    source: "get-on-board",
    sourceId: cleanText(raw.id) || cleanText(attributes.id),
    title,
    company: companyName || undefined,
    description,
    url,
    applyUrl: url,
    contactEmails: extractContactEmails(description, raw),
    location: location || undefined,
    country: countries[0] || undefined,
    remote: attributes.remote === true || /remote/i.test(modality),
    postedAt: typeof attributes.published_at === "number" ||
        typeof attributes.published_at === "string"
      ? String(attributes.published_at)
      : undefined,
    tags: [
      cleanText(attributes.category_name),
      cleanText(attributes.seniority),
      modality,
      ...(Array.isArray(attributes.tags)
        ? attributes.tags.map((tag) => cleanText(tag))
        : []),
      ...countries,
    ].filter(Boolean),
    raw,
  };
}

export async function scrapeGetOnBoard(
  query: ScraperQuery,
): Promise<JobPosting[]> {
  const limit = Math.max(1, Math.min(query.limit ?? 50, 100));
  const keywords = queryVariants(query, 3);
  const searchTerms = keywords.length ? keywords : [""];
  const perKeyword = Math.max(1, Math.ceil(limit / searchTerms.length));
  const rawJobs: RawJobInput[] = [];

  for (const keyword of searchTerms) {
    try {
      const url = queryUrl(GETONBRD_SEARCH, {
        // `query` is required by the API; without a keyword fall back to
        // the remote browse requirement instead of an empty search.
        query: keyword || undefined,
        remote: keyword ? undefined : "true",
        per_page: Math.min(100, perKeyword * 3),
        page: 1,
      }) + "&expand[]=company";
      const payload = await fetchJson<unknown>(url, { timeoutMs: 30_000 });
      rawJobs.push(
        ...listJobs(payload)
          .map((job) => normalizeGetOnBoardJob(job))
          .filter((job): job is RawJobInput => job !== null),
      );
      if (rawJobs.length >= limit) break;
    } catch (error) {
      console.warn(
        `[get-on-board] search failed for ${keyword || "remote"}: ${
          formatError(error)
        }`,
      );
    }
  }

  const jobs = await makeJobs(rawJobs);
  return filterKeywords(jobs, query).slice(0, limit);
}

function listJobs(payload: unknown): unknown[] {
  if (Array.isArray(payload)) return payload;
  if (!isRecord(payload) || !Array.isArray(payload.data)) return [];
  return payload.data;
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
