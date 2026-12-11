import type { JobPosting, RawJobInput, ScraperQuery } from "./types.ts";
import { mapWithConcurrency, scraperConcurrency } from "./concurrency.ts";
import { makeJobs } from "./job.ts";
import { extractContactEmails } from "./contactExtractor.ts";
import { fetchJson } from "../utils/http.ts";
import { cleanText, stripHtml } from "../utils/text.ts";
import { getList } from "../config/env.ts";

const LEVER_API = "https://api.lever.co/v0/postings";

/**
 * Curated defaults, validated live 2026-12-10 (each returned >0 postings).
 * The originally probed candidates (netflix, ramp, mercury, benchling,
 * anduril, verkada, faire, robinhood, discord) all returned 404 and `lever`
 * returned 0, so these validated boards replace them. `leverdemo` is a test
 * account and is intentionally excluded. `LEVER_COMPANIES` overrides this.
 */
export const DEFAULT_LEVER_COMPANIES = [
  "metabase",
  "palantir",
  "unlimit",
  "zoox",
  "field-ai",
  "cfsenergy",
  "kepler",
  "elroyair",
];

export function normalizeLeverJob(
  raw: unknown,
  company: string,
): RawJobInput | null {
  if (!isRecord(raw)) return null;
  const title = cleanText(raw.text);
  const url = cleanText(raw.hostedUrl) || cleanText(raw.applyUrl);
  if (!title || !url) return null;

  const categories = isRecord(raw.categories) ? raw.categories : {};
  const allLocations = Array.isArray(categories.allLocations)
    ? categories.allLocations.map((loc) => cleanText(loc)).filter(Boolean)
    : [];
  const location = cleanText(categories.location) || allLocations[0] || "";
  const workplaceType = cleanText(raw.workplaceType);
  const descriptionSource = cleanText(raw.descriptionPlain) ||
    cleanText(raw.descriptionBodyPlain);
  const description = descriptionSource ? descriptionSource : stripHtml(
    cleanText(raw.description) || cleanText(raw.descriptionBody),
  );

  return {
    source: "lever",
    sourceId: cleanText(raw.id),
    title,
    company: cleanText(company) || undefined,
    description,
    url,
    applyUrl: cleanText(raw.applyUrl) || url,
    contactEmails: extractContactEmails(description, raw),
    location: location || undefined,
    country: cleanText(raw.country) || undefined,
    remote: workplaceType.toLowerCase() === "remote" ||
      /remote/i.test(location),
    postedAt: typeof raw.createdAt === "number" ? raw.createdAt : undefined,
    tags: [
      cleanText(categories.team),
      cleanText(categories.department),
      cleanText(categories.commitment),
      workplaceType,
    ].filter(Boolean),
    raw,
  };
}

export async function scrapeLever(
  query: ScraperQuery,
): Promise<JobPosting[]> {
  const limit = Math.max(1, Math.min(query.limit ?? 50, 100));
  const envCompanies = getList("LEVER_COMPANIES")
    .map((value) => value.trim())
    .filter(Boolean);
  const companies = envCompanies.length
    ? envCompanies
    : DEFAULT_LEVER_COMPANIES;
  const perCompany = Math.max(1, Math.ceil(limit / companies.length));

  const settled = await mapWithConcurrency(
    companies,
    scraperConcurrency(),
    (company) => scrapeCompany(company, query, perCompany),
  );
  const jobs = settled.flatMap((result) =>
    result.status === "fulfilled" ? result.value : []
  );
  return jobs.slice(0, limit);
}

async function scrapeCompany(
  company: string,
  query: ScraperQuery,
  perCompany: number,
): Promise<JobPosting[]> {
  try {
    const url = `${LEVER_API}/${encodeURIComponent(company)}?mode=json`;
    const payload = await fetchJson<unknown>(url);
    if (!Array.isArray(payload)) return [];
    const rawJobs = payload
      .map((raw) => normalizeLeverJob(raw, company))
      .filter((job): job is RawJobInput => job !== null);
    const jobs = await makeJobs(rawJobs);
    return filterKeywords(jobs, query).slice(0, perCompany);
  } catch (error) {
    console.warn(`[lever] company ${company} failed: ${formatError(error)}`);
    return [];
  }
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
