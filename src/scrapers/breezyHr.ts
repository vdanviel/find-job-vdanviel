import type { JobPosting, RawJobInput, ScraperQuery } from "./types.ts";
import { mapWithConcurrency, scraperConcurrency } from "./concurrency.ts";
import { makeJobs } from "./job.ts";
import { extractContactEmails } from "./contactExtractor.ts";
import { extractJSONLD } from "./html.ts";
import { fetchJson, fetchText } from "../utils/http.ts";
import { cleanText, stripHtml } from "../utils/text.ts";
import { getList } from "../config/env.ts";

/**
 * Curated defaults, validated live 2026-12-10 via the keyless public feed
 * `GET https://{company}.breezy.hr/json` (bare array, no description).
 * `thirdchannel-inc` returned 668 positions. Dropped: `breezy` (its own
 * demo tenant with fake postings), `remote` (0 positions), and probed
 * slugs that 404 (salesloft, drift, zapier, deel...). The documented
 * `api.breezy.hr` API needs a per-company token, so it is not usable here.
 * `BREEZY_COMPANIES` overrides this list.
 */
export const DEFAULT_BREEZY_COMPANIES = [
  "thirdchannel-inc",
];

export function normalizeBreezyJob(
  raw: unknown,
  companySlug: string,
): RawJobInput | null {
  if (!isRecord(raw)) return null;
  const title = cleanText(raw.name) || cleanText(raw.title);
  const url = cleanText(raw.url);
  if (!title || !url) return null;

  const company = isRecord(raw.company)
    ? cleanText(raw.company.name)
    : cleanText(companySlug);
  const location = breezyLocation(raw);
  const typeName = isRecord(raw.type) ? cleanText(raw.type.name) : "";

  return {
    source: "breezy-hr",
    sourceId: cleanText(raw.friendly_id) || cleanText(raw.id),
    title,
    company: company || undefined,
    description: "",
    url,
    applyUrl: url,
    contactEmails: [],
    location: location || undefined,
    remote: /remote/i.test(location) || breezyIsRemote(raw),
    postedAt: cleanText(raw.published_date) || undefined,
    tags: [
      typeName,
      cleanText(raw.department),
      cleanText(raw.salary),
    ].filter(Boolean),
    raw,
  };
}

export async function scrapeBreezyHr(
  query: ScraperQuery,
): Promise<JobPosting[]> {
  const limit = Math.max(1, Math.min(query.limit ?? 50, 100));
  const envCompanies = getList("BREEZY_COMPANIES")
    .map((value) => value.trim())
    .filter(Boolean);
  const companies = envCompanies.length
    ? envCompanies
    : DEFAULT_BREEZY_COMPANIES;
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
    const url = `https://${companySlug}.breezy.hr/json`;
    const payload = await fetchJson<unknown>(url);
    if (!Array.isArray(payload)) return [];
    const rawJobs = payload
      .map((raw) => normalizeBreezyJob(raw, companySlug))
      .filter((job): job is RawJobInput => job !== null);
    const selected = filterRawKeywords(rawJobs, query).slice(0, perCompany);

    // The feed has no description. Best-effort enrichment from the posting
    // page's JobPosting JSON-LD (some tenants block plain clients there);
    // a failed detail keeps the feed job with an empty description.
    const enriched = await Promise.all(
      selected.map((job) => enrichFromDetail(job)),
    );
    return await makeJobs(enriched);
  } catch (error) {
    console.warn(
      `[breezy-hr] company ${companySlug} failed: ${formatError(error)}`,
    );
    return [];
  }
}

async function enrichFromDetail(job: RawJobInput): Promise<RawJobInput> {
  try {
    const html = await fetchText(job.url);
    for (const entry of extractJSONLD(html)) {
      if (!isRecord(entry) || entry["@type"] !== "JobPosting") continue;
      const description = stripHtml(cleanText(entry.description));
      if (!description) return job;
      return {
        ...job,
        description,
        contactEmails: extractContactEmails(description, entry),
      };
    }
    return job;
  } catch {
    return job;
  }
}

function breezyLocation(raw: Record<string, unknown>): string {
  if (Array.isArray(raw.locations)) {
    const primary = raw.locations.find((loc) =>
      isRecord(loc) && loc.primary === true
    );
    if (isRecord(primary)) {
      const name = locationName(primary);
      if (name) return name;
    }
    for (const loc of raw.locations) {
      if (!isRecord(loc)) continue;
      const name = locationName(loc);
      if (name) return name;
    }
  }
  if (isRecord(raw.location)) return locationName(raw.location);
  return "";
}

function locationName(loc: Record<string, unknown>): string {
  const direct = cleanText(loc.name);
  if (direct) return direct;
  const parts = [cleanText(loc.city)];
  if (isRecord(loc.state)) parts.push(cleanText(loc.state.name));
  if (isRecord(loc.country)) parts.push(cleanText(loc.country.name));
  return parts.filter(Boolean).join(", ");
}

function breezyIsRemote(raw: Record<string, unknown>): boolean {
  const check = (loc: unknown): boolean => {
    if (!isRecord(loc)) return false;
    if (loc.is_remote === true) return true;
    const details = cleanText(loc.remote_details).toLowerCase();
    return details.startsWith("remote");
  };
  if (check(raw.location)) return true;
  return Array.isArray(raw.locations) && raw.locations.some(check);
}

function filterRawKeywords(
  jobs: RawJobInput[],
  query: ScraperQuery,
): RawJobInput[] {
  const terms = keywordTerms(query);
  if (!terms.length) return jobs;
  const matching = jobs.filter((job) => {
    const haystack = `${job.title} ${job.company ?? ""} ${job.location ?? ""} ${
      (job.tags ?? []).join(" ")
    }`.toLowerCase();
    return terms.some((term) => haystack.includes(term));
  });
  // Keep the unfiltered pool when nothing matches (greenhouse precedent).
  return matching.length ? matching : jobs;
}

function keywordTerms(query: ScraperQuery): string[] {
  const keywords = [...(query.keywords ?? []), query.query ?? ""].join(" ")
    .toLowerCase().trim();
  if (!keywords) return [];
  return keywords.split(/[^a-z0-9+#.-]+/i).filter((term) => term.length > 2)
    .slice(0, 10);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function formatError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
