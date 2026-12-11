import type { JobPosting, RawJobInput, ScraperQuery } from "./types.ts";
import { mapWithConcurrency, scraperConcurrency } from "./concurrency.ts";
import { makeJobs } from "./job.ts";
import { extractContactEmails } from "./contactExtractor.ts";
import { fetchJson } from "../utils/http.ts";
import { cleanText, stripHtml } from "../utils/text.ts";
import { getList } from "../config/env.ts";

/**
 * Curated defaults, validated live 2026-12-10 via the public JSON Feed
 * `GET https://{career-host}/jobs.json` (paginated through `next_url`).
 * Identifiers are full career-site hostnames, not bare slugs. Dropped:
 * `hem.teamtailor.com` (0 jobs). The official API needs a per-tenant key,
 * so the public feeds are used instead. `TEAMTAILOR_HOSTS` overrides this
 * list (bare slugs expand to `{slug}.teamtailor.com`).
 */
export const DEFAULT_TEAMTAILOR_HOSTS = [
  "career.teamtailor.com",
  "polestar.teamtailor.com",
];

const MAX_PAGES_PER_HOST = 3;

export function normalizeTeamtailorJob(
  raw: unknown,
  host: string,
): RawJobInput | null {
  if (!isRecord(raw)) return null;
  const posting = isRecord(raw._jobposting) ? raw._jobposting : {};
  const title = cleanText(raw.title) || cleanText(posting.title);
  const url = cleanText(raw.url);
  if (!title || !url) return null;

  const identifier = isRecord(posting.identifier)
    ? cleanText(posting.identifier.value)
    : "";
  const organization = isRecord(posting.hiringOrganization)
    ? cleanText(posting.hiringOrganization.name)
    : "";
  const location = teamtailorLocation(posting);
  const description = stripHtml(
    cleanText(posting.description) || cleanText(raw.content_html) ||
      cleanText(raw.content),
  );

  return {
    source: "teamtailor",
    sourceId: identifier || cleanText(raw.id),
    title,
    company: organization || host.split(".")[0] || undefined,
    description,
    url,
    applyUrl: url,
    contactEmails: extractContactEmails(description, raw),
    location: location || undefined,
    remote: /remote/i.test(location),
    postedAt: cleanText(raw.date_published) ||
      cleanText(posting.datePosted) || undefined,
    tags: [cleanText(posting.employmentType)].filter(Boolean),
    raw,
  };
}

/** Accepts a bare slug or a full career-site hostname and returns the host. */
export function teamtailorHost(value: string): string {
  const trimmed = value.trim().toLowerCase().replace(/^https?:\/\//, "")
    .split("/")[0] ?? "";
  if (!trimmed) return "";
  return trimmed.includes(".") ? trimmed : `${trimmed}.teamtailor.com`;
}

export async function scrapeTeamtailor(
  query: ScraperQuery,
): Promise<JobPosting[]> {
  const limit = Math.max(1, Math.min(query.limit ?? 50, 100));
  const envHosts = getList("TEAMTAILOR_HOSTS")
    .map(teamtailorHost)
    .filter(Boolean);
  const hosts = envHosts.length ? envHosts : DEFAULT_TEAMTAILOR_HOSTS;
  const perHost = Math.max(1, Math.ceil(limit / hosts.length));

  const settled = await mapWithConcurrency(
    hosts,
    scraperConcurrency(),
    (host) => scrapeHost(host, query, perHost),
  );
  const jobs = settled.flatMap((result) =>
    result.status === "fulfilled" ? result.value : []
  );
  return jobs.slice(0, limit);
}

async function scrapeHost(
  host: string,
  query: ScraperQuery,
  perHost: number,
): Promise<JobPosting[]> {
  try {
    const rawJobs: RawJobInput[] = [];
    let pageUrl: string | undefined = `https://${host}/jobs.json`;
    for (
      let page = 0;
      pageUrl && page < MAX_PAGES_PER_HOST && rawJobs.length < perHost * 3;
      page++
    ) {
      const payload: unknown = await fetchJson<unknown>(pageUrl, {});
      if (!isRecord(payload) || !Array.isArray(payload.items)) break;
      rawJobs.push(
        ...payload.items
          .map((item) => normalizeTeamtailorJob(item, host))
          .filter((job): job is RawJobInput => job !== null),
      );
      pageUrl = cleanText(payload.next_url) ||
        cleanText(payload.nextUrl) || undefined;
    }
    const jobs = await makeJobs(rawJobs);
    return filterKeywords(jobs, query).slice(0, perHost);
  } catch (error) {
    console.warn(`[teamtailor] host ${host} failed: ${formatError(error)}`);
    return [];
  }
}

function teamtailorLocation(posting: Record<string, unknown>): string {
  const locations = Array.isArray(posting.jobLocation)
    ? posting.jobLocation
    : [];
  for (const entry of locations) {
    if (!isRecord(entry)) continue;
    const address = isRecord(entry.address) ? entry.address : entry;
    const parts = [
      cleanText(address.addressLocality),
      cleanText(address.addressRegion),
      cleanText(address.addressCountry),
    ].filter(Boolean);
    if (parts.length) return parts.join(", ");
  }
  return "";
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
