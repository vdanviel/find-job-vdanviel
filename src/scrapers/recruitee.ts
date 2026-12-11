import type { JobPosting, RawJobInput, ScraperQuery } from "./types.ts";
import { mapWithConcurrency, scraperConcurrency } from "./concurrency.ts";
import { makeJobs } from "./job.ts";
import { extractContactEmails } from "./contactExtractor.ts";
import { fetchJson } from "../utils/http.ts";
import { cleanText, stripHtml } from "../utils/text.ts";
import { getList } from "../config/env.ts";

/**
 * Curated defaults, validated live 2026-12-10 via the keyless careers-site
 * API `GET https://{company}.recruitee.com/api/offers/`. Dropped probed
 * slugs that 404 (mollie, picnic, adyen, tomtom...). Note Recruitee plans
 * to require a per-company `X-Careers-Sites-Token` from 2027-02-10; the
 * documented XML feeds (`/api/offers.xml`) are the announced fallback.
 * `RECRUITEE_COMPANIES` overrides this list.
 */
export const DEFAULT_RECRUITEE_COMPANIES = [
  "vandebron",
  "bunq",
];

export function normalizeRecruiteeJob(
  raw: unknown,
  companySlug: string,
): RawJobInput | null {
  if (!isRecord(raw)) return null;
  const title = cleanText(raw.title);
  const url = cleanText(raw.careers_url) || cleanText(raw.careers_apply_url);
  if (!title || !url) return null;

  const location = recruiteeLocation(raw);
  const description = stripHtml(
    [cleanText(raw.description), cleanText(raw.requirements)].filter(Boolean)
      .join("\n"),
  );

  return {
    source: "recruitee",
    sourceId: cleanText(raw.id) || cleanText(raw.guid) ||
      cleanText(raw.slug),
    title,
    company: cleanText(raw.company_name) || cleanText(companySlug) ||
      undefined,
    description,
    url,
    applyUrl: cleanText(raw.careers_apply_url) || url,
    contactEmails: extractContactEmails(description, raw),
    location: location || undefined,
    country: cleanText(raw.country_code) || undefined,
    remote: raw.remote === true || /remote/i.test(location),
    postedAt: recruiteeDate(raw.published_at) ||
      recruiteeDate(raw.created_at),
    tags: [
      cleanText(raw.department),
      cleanText(raw.employment_type_code),
      cleanText(raw.category_code),
      ...(Array.isArray(raw.tags) ? raw.tags.map((tag) => cleanText(tag)) : []),
    ].filter(Boolean),
    raw,
  };
}

export async function scrapeRecruitee(
  query: ScraperQuery,
): Promise<JobPosting[]> {
  const limit = Math.max(1, Math.min(query.limit ?? 50, 100));
  const envCompanies = getList("RECRUITEE_COMPANIES")
    .map((value) => value.trim())
    .filter(Boolean);
  const companies = envCompanies.length
    ? envCompanies
    : DEFAULT_RECRUITEE_COMPANIES;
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
  companySlug: string,
  query: ScraperQuery,
  perCompany: number,
): Promise<JobPosting[]> {
  try {
    const url = `https://${companySlug}.recruitee.com/api/offers/`;
    const payload = await fetchJson<unknown>(url);
    if (!isRecord(payload) || !Array.isArray(payload.offers)) return [];
    const rawJobs = payload.offers
      .map((raw) => normalizeRecruiteeJob(raw, companySlug))
      .filter((job): job is RawJobInput => job !== null);
    const jobs = await makeJobs(rawJobs);
    return filterKeywords(jobs, query).slice(0, perCompany);
  } catch (error) {
    console.warn(
      `[recruitee] company ${companySlug} failed: ${formatError(error)}`,
    );
    return [];
  }
}

function recruiteeLocation(raw: Record<string, unknown>): string {
  const structured = [
    cleanText(raw.city),
    cleanText(raw.state_name),
    cleanText(raw.country),
  ].filter(Boolean).join(", ");
  if (structured && structured.toLowerCase() !== "remote job") {
    return structured;
  }
  if (Array.isArray(raw.locations)) {
    for (const entry of raw.locations) {
      if (!isRecord(entry)) continue;
      const loc = [
        cleanText(entry.city),
        cleanText(entry.state),
        cleanText(entry.country),
      ].filter(Boolean).join(", ");
      if (loc) return loc;
    }
  }
  return structured || cleanText(raw.location);
}

/** Recruitee publishes non-ISO timestamps like `2026-12-02 10:49:23 UTC`. */
function recruiteeDate(value: unknown): string | undefined {
  const raw = cleanText(value);
  if (!raw) return undefined;
  const converted = raw.replace(/\s+UTC$/, "Z").replace(" ", "T");
  return converted || undefined;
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
