import type { JobPosting, RawJobInput, ScraperQuery } from "./types.ts";
import { mapWithConcurrency, scraperConcurrency } from "./concurrency.ts";
import { makeJobs } from "./job.ts";
import { extractContactEmails } from "./contactExtractor.ts";
import { fetchJson, queryUrl } from "../utils/http.ts";
import { cleanText, stripHtml } from "../utils/text.ts";
import { getList } from "../config/env.ts";
import { queryVariants } from "./htmlListing.ts";

const SMARTRECRUITERS_API = "https://api.smartrecruiters.com/v1/companies";

/**
 * Curated defaults, validated live 2026-12-10 (each returned >0 postings
 * via `totalFound`; identifiers are case-sensitive). Dropped: Visa,
 * Atlassian, AECOM, Syngenta, Rexel, AccorHotels (0 public postings),
 * HireVue (only 3 jobs, too fragile). `SMARTRECRUITERS_COMPANIES`
 * overrides this list.
 */
export const DEFAULT_SMARTRECRUITERS_COMPANIES = [
  "BoschGroup",
  "TurnerTownsend",
  "Eurofins",
  "PilotCompany",
  "Ubisoft2",
];

export function normalizeSmartRecruitersJob(
  raw: unknown,
  companyId: string,
): RawJobInput | null {
  if (!isRecord(raw)) return null;
  const title = cleanText(raw.name) || cleanText(raw.title);
  const company = isRecord(raw.company)
    ? cleanText(raw.company.name)
    : cleanText(companyId);
  const identifier = isRecord(raw.company)
    ? cleanText(raw.company.identifier) || cleanText(companyId)
    : cleanText(companyId);
  const sourceId = cleanText(raw.id);
  // Detail payloads carry postingUrl/applyUrl; list payloads have neither,
  // so fall back to the public job page pattern for that posting.
  const url = cleanText(raw.postingUrl) ||
    cleanText(raw.applyUrl) ||
    (sourceId && identifier
      ? `https://jobs.smartrecruiters.com/${identifier}/${sourceId}`
      : "");
  if (!title || !url) return null;

  const location = smartRecruitersLocation(raw);
  const description = stripHtml(smartRecruitersDescription(raw));

  return {
    source: "smartrecruiters",
    sourceId,
    title,
    company: company || identifier || undefined,
    description,
    url,
    applyUrl: cleanText(raw.applyUrl) || url,
    contactEmails: extractContactEmails(description, raw),
    location: location || undefined,
    remote: isRecord(raw.location) && raw.location.remote === true ||
      /remote/i.test(location),
    postedAt: cleanText(raw.releasedDate) || undefined,
    tags: [
      labelOf(raw.department),
      labelOf(raw.function),
      labelOf(raw.typeOfEmployment),
      labelOf(raw.experienceLevel),
    ].filter(Boolean),
    raw,
  };
}

export async function scrapeSmartRecruiters(
  query: ScraperQuery,
): Promise<JobPosting[]> {
  const limit = Math.max(1, Math.min(query.limit ?? 50, 100));
  const envCompanies = getList("SMARTRECRUITERS_COMPANIES")
    .map((value) => value.trim())
    .filter(Boolean);
  const companies = envCompanies.length
    ? envCompanies
    : DEFAULT_SMARTRECRUITERS_COMPANIES;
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
  companyId: string,
  query: ScraperQuery,
  perCompany: number,
): Promise<JobPosting[]> {
  try {
    // Phase 1: list postings (server-side keyword search via `q`), then
    // keyword-filter and slice. Huge boards (thousands of postings) must
    // not trigger a detail fetch per posting.
    const keyword = queryVariants(query, 1)[0] ?? "";
    const listUrl = queryUrl(
      `${SMARTRECRUITERS_API}/${encodeURIComponent(companyId)}/postings`,
      { q: keyword || undefined, limit: 100, offset: 0 },
    );
    const listPayload = await fetchJson<unknown>(listUrl, {});
    const listed = listPostings(listPayload)
      .map((raw) => normalizeSmartRecruitersJob(raw, companyId))
      .filter((job): job is RawJobInput => job !== null);
    const selected = filterRawKeywords(listed, query).slice(0, perCompany);

    // Phase 2: fetch the detail posting (description sections, apply URL)
    // only for selected jobs. A failed detail keeps the list job.
    const detailed = await Promise.all(
      selected.map(async (job) => {
        if (!job.sourceId) return job;
        try {
          const detailUrl = `${SMARTRECRUITERS_API}/${
            encodeURIComponent(companyId)
          }/postings/${job.sourceId}`;
          const detailPayload = await fetchJson<unknown>(detailUrl, {});
          return normalizeSmartRecruitersJob(detailPayload, companyId) ?? job;
        } catch {
          return job;
        }
      }),
    );
    return await makeJobs(detailed);
  } catch (error) {
    console.warn(
      `[smartrecruiters] company ${companyId} failed: ${formatError(error)}`,
    );
    return [];
  }
}

function listPostings(payload: unknown): unknown[] {
  if (!isRecord(payload) || !Array.isArray(payload.content)) return [];
  return payload.content;
}

function smartRecruitersDescription(raw: Record<string, unknown>): string {
  if (!isRecord(raw.jobAd) || !isRecord(raw.jobAd.sections)) return "";
  const sections = raw.jobAd.sections;
  const order = [
    "companyDescription",
    "jobDescription",
    "qualifications",
    "additionalInformation",
  ];
  const parts: string[] = [];
  for (const key of order) {
    const section = sections[key];
    if (isRecord(section)) parts.push(cleanText(section.text));
  }
  return parts.filter(Boolean).join("\n");
}

function smartRecruitersLocation(raw: Record<string, unknown>): string {
  if (!isRecord(raw.location)) return cleanText(raw.location);
  return cleanText(raw.location.fullLocation) ||
    [
      cleanText(raw.location.city),
      cleanText(raw.location.region),
      cleanText(raw.location.country),
    ].filter(Boolean).join(", ");
}

function labelOf(value: unknown): string {
  return isRecord(value) ? cleanText(value.label) : cleanText(value);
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
