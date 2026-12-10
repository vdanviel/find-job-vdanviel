import type { JobPosting, RawJobInput, ScraperQuery } from "./types.ts";
import { makeJobs } from "./job.ts";
import { extractContactEmails } from "./contactExtractor.ts";
import { fetchJson, queryUrl } from "../utils/http.ts";
import { cleanText, stripHtml } from "../utils/text.ts";
import { queryVariants } from "./htmlListing.ts";
import { getEnv } from "../config/env.ts";

const HIMALAYAS_SEARCH = "https://himalayas.app/jobs/api/search";

/**
 * Official public API, validated live 2026-12-10 (no auth required; an
 * optional free `HIMALAYAS_API_KEY` raises rate limits):
 * `GET /jobs/api/search?q={term}` returns 20 jobs/page with full HTML
 * descriptions and a canonical `guid` URL per job.
 */
export function normalizeHimalayasJob(raw: unknown): RawJobInput | null {
  if (!isRecord(raw)) return null;
  const title = cleanText(raw.title);
  const url = cleanText(raw.guid) || cleanText(raw.applicationLink) ||
    cleanText(raw.url);
  if (!title || !url) return null;

  const description = stripHtml(
    cleanText(raw.description) ||
      cleanText(raw.excerpt),
  );
  const restrictions = Array.isArray(raw.locationRestrictions)
    ? raw.locationRestrictions.map((loc) => cleanText(loc)).filter(Boolean)
    : [];

  return {
    source: "himalayas",
    sourceId: cleanText(raw.guid) || cleanText(raw.id),
    title,
    company: cleanText(raw.companyName) || cleanText(raw.company) ||
      undefined,
    description,
    url,
    applyUrl: cleanText(raw.applicationLink) || url,
    contactEmails: extractContactEmails(description, raw),
    location: restrictions.join(", ") || "Remote",
    remote: true,
    seniority: Array.isArray(raw.seniority)
      ? raw.seniority.map((level) => cleanText(level)).filter(Boolean)
        .join(", ") || undefined
      : cleanText(raw.seniority) || undefined,
    postedAt: typeof raw.pubDate === "number" ||
        typeof raw.pubDate === "string"
      ? String(raw.pubDate)
      : undefined,
    tags: [
      cleanText(raw.employmentType),
      ...(Array.isArray(raw.categories)
        ? raw.categories.map((cat) => cleanText(cat))
        : []),
      ...(Array.isArray(raw.parentCategories)
        ? raw.parentCategories.map((cat) => cleanText(cat))
        : []),
    ].filter(Boolean),
    raw,
  };
}

export async function scrapeHimalayas(
  query: ScraperQuery,
): Promise<JobPosting[]> {
  const limit = Math.max(1, Math.min(query.limit ?? 50, 100));
  const keywords = queryVariants(query, 3);
  const searchTerms = keywords.length ? keywords : [""];
  const rawJobs: RawJobInput[] = [];

  const headers: Record<string, string> = {};
  const apiKey = getEnv("HIMALAYAS_API_KEY");
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

  for (const keyword of searchTerms) {
    try {
      const url = queryUrl(HIMALAYAS_SEARCH, {
        q: keyword || undefined,
        worldwide: keyword ? undefined : "true",
        sort: "recent",
      });
      const payload = await fetchJson<unknown>(url, {
        headers,
        timeoutMs: 30_000,
      });
      rawJobs.push(
        ...listJobs(payload)
          .map((job) => normalizeHimalayasJob(job))
          .filter((job): job is RawJobInput => job !== null),
      );
      if (rawJobs.length >= limit) break;
    } catch (error) {
      console.warn(
        `[himalayas] search failed for ${keyword || "worldwide"}: ${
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
  if (!isRecord(payload) || !Array.isArray(payload.jobs)) return [];
  return payload.jobs;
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
