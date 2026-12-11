import type { JobPosting, RawJobInput, ScraperQuery } from "./types.ts";
import { mapWithConcurrency, scraperConcurrency } from "./concurrency.ts";
import { makeJobs } from "./job.ts";
import { extractContactEmails } from "./contactExtractor.ts";
import { fetchJson } from "../utils/http.ts";
import { cleanText } from "../utils/text.ts";
import { getList } from "../config/env.ts";

/**
 * Curated defaults, validated live 2026-12-10 via the keyless per-tenant
 * API `GET https://api.inhire.app/job-posts/public/pages` with the
 * `X-Tenant: {slug}` header. `Cora` returned 5 published jobs and
 * `foxbit` 2. Dropped: `nubank` (0 jobs). The public payload is
 * summary-only (no description/date; the full detail endpoint needs a
 * Bearer token), so jobs keep an empty description and rely on
 * title/company matching. `INHIRE_TENANTS` overrides this list.
 */
export const DEFAULT_INHIRE_TENANTS = [
  "foxbit",
  "cora",
];

const INHIRE_API = "https://api.inhire.app/job-posts/public/pages";

export function normalizeInhireJob(
  raw: unknown,
  tenantSlug: string,
  tenantName?: string,
): RawJobInput | null {
  if (!isRecord(raw)) return null;
  const title = cleanText(raw.displayName) || cleanText(raw.title);
  const jobId = cleanText(raw.jobId) || cleanText(raw.id);
  if (!title || !jobId) return null;

  const workplaceType = cleanText(raw.workplaceType);
  const location = cleanText(raw.location);

  return {
    source: "inhire",
    sourceId: jobId,
    title,
    company: cleanText(tenantName) || cleanText(tenantSlug) || undefined,
    description: "",
    // Summary-only feed: link to the tenant career page job route (SPA).
    url: `https://${tenantSlug}.inhire.app/jobs/${jobId}`,
    applyUrl: `https://${tenantSlug}.inhire.app/jobs/${jobId}`,
    contactEmails: extractContactEmails(raw),
    location: location || undefined,
    remote: workplaceType.toLowerCase() === "remote" ||
      /remote/i.test(location),
    tags: [workplaceType].filter(Boolean),
    raw,
  };
}

export async function scrapeInhire(
  query: ScraperQuery,
): Promise<JobPosting[]> {
  const limit = Math.max(1, Math.min(query.limit ?? 50, 100));
  const envTenants = getList("INHIRE_TENANTS")
    .map((value) => value.trim())
    .filter(Boolean);
  const tenants = envTenants.length ? envTenants : DEFAULT_INHIRE_TENANTS;
  const perTenant = Math.max(1, Math.ceil(limit / tenants.length));

  const settled = await mapWithConcurrency(
    tenants,
    scraperConcurrency(),
    (tenant) => scrapeTenant(tenant, query, perTenant),
  );
  const jobs = settled.flatMap((result) =>
    result.status === "fulfilled" ? result.value : []
  );
  return jobs.slice(0, limit);
}

async function scrapeTenant(
  tenantSlug: string,
  query: ScraperQuery,
  perTenant: number,
): Promise<JobPosting[]> {
  try {
    const payload = await fetchJson<unknown>(INHIRE_API, {
      headers: { "X-Tenant": tenantSlug },
    });
    if (!isRecord(payload) || !Array.isArray(payload.jobsPage)) return [];
    const tenantName = cleanText(payload.tenantName);
    const rawJobs = payload.jobsPage
      .filter((job) => isRecord(job) && cleanText(job.status) === "published")
      .map((raw) => normalizeInhireJob(raw, tenantSlug, tenantName))
      .filter((job): job is RawJobInput => job !== null);
    const jobs = await makeJobs(rawJobs);
    return filterKeywords(jobs, query).slice(0, perTenant);
  } catch (error) {
    console.warn(`[inhire] tenant ${tenantSlug} failed: ${formatError(error)}`);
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
