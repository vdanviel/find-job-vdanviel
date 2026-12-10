import type { JobPosting, RawJobInput, ScraperQuery } from "./types.ts";
import { makeJobs } from "./job.ts";
import { extractContactEmails } from "./contactExtractor.ts";
import { fetchJson, queryUrl } from "../utils/http.ts";
import { cleanText, stripHtml } from "../utils/text.ts";
import { queryVariants } from "./htmlListing.ts";

const FOURDAYWEEK_API = "https://4dayweek.io/api/v2/jobs";

/**
 * Official public API, validated live 2026-12-10 (no auth; 60 req/min/IP):
 * `GET /api/v2/jobs?q={term}&limit={n}` returns
 * `{data:[...], page, limit, total, has_more}`. Note salaries are in cents.
 */
export function normalizeFourDayWeekJob(raw: unknown): RawJobInput | null {
  if (!isRecord(raw)) return null;
  const title = cleanText(raw.title);
  const url = cleanText(raw.url);
  if (!title || !url) return null;

  const company = isRecord(raw.company)
    ? cleanText(raw.company.name)
    : cleanText(raw.company);
  const description = stripHtml(cleanText(raw.description));
  const locations = Array.isArray(raw.locations)
    ? raw.locations
      .filter(isRecord)
      .map((loc) =>
        [
          cleanText(loc.city),
          cleanText(loc.country),
        ].filter(Boolean).join(", ")
      )
      .filter(Boolean)
    : [];
  const stackTags = ["skills", "stack", "tools"]
    .flatMap((key) =>
      Array.isArray(raw[key])
        ? (raw[key] as unknown[]).map((entry) =>
          isRecord(entry) ? cleanText(entry.name) : cleanText(entry)
        )
        : []
    )
    .filter(Boolean);
  const arrangement = cleanText(raw.work_arrangement);

  return {
    source: "4dayweek",
    sourceId: cleanText(raw.id) || cleanText(raw.slug),
    title,
    company: company || undefined,
    description,
    url,
    applyUrl: url,
    contactEmails: extractContactEmails(description, raw),
    location: locations[0] || undefined,
    remote: arrangement.toLowerCase() === "remote" ||
      locations.some((loc) => /remote/i.test(loc)),
    seniority: cleanText(raw.level) || undefined,
    postedAt: cleanText(raw.posted_at) || undefined,
    tags: [
      cleanText(raw.category),
      cleanText(raw.role),
      cleanText(raw.contract_type),
      cleanText(raw.schedule_type),
      arrangement,
      ...locations,
      ...stackTags,
    ].filter(Boolean),
    raw,
  };
}

export async function scrapeFourDayWeek(
  query: ScraperQuery,
): Promise<JobPosting[]> {
  const limit = Math.max(1, Math.min(query.limit ?? 50, 100));
  const keywords = queryVariants(query, 3);
  const searchTerms = keywords.length ? keywords : [""];
  const perKeyword = Math.max(1, Math.ceil(limit / searchTerms.length));
  const rawJobs: RawJobInput[] = [];

  for (const keyword of searchTerms) {
    try {
      const url = queryUrl(FOURDAYWEEK_API, {
        q: keyword || undefined,
        limit: Math.min(100, perKeyword * 2),
        sort: "date",
      });
      const payload = await fetchJson<unknown>(url, { timeoutMs: 30_000 });
      rawJobs.push(
        ...listJobs(payload)
          .map((job) => normalizeFourDayWeekJob(job))
          .filter((job): job is RawJobInput => job !== null),
      );
      if (rawJobs.length >= limit) break;
    } catch (error) {
      console.warn(
        `[4dayweek] search failed for ${keyword || "all"}: ${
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
