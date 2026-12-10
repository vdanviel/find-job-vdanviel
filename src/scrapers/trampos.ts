import type { JobPosting, RawJobInput, ScraperQuery } from "./types.ts";
import { makeJobs } from "./job.ts";
import { extractContactEmails } from "./contactExtractor.ts";
import { extractJSONLD } from "./html.ts";
import { fetchJson, fetchText, queryUrl } from "../utils/http.ts";
import { cleanText, stripHtml } from "../utils/text.ts";

const TRAMPOS_API = "https://trampos.co/api/oportunidades.json";
const MAX_PAGES = 5;

/**
 * Public feed, validated live 2026-12-10: `GET /api/oportunidades.json`
 * (10 most-recent-first items per page, no search params — `q` is ignored,
 * so keywords are filtered locally on title+company). Feed items carry no
 * description/location; selected jobs are enriched from the detail page's
 * JobPosting JSON-LD on a best-effort basis.
 */
export function normalizeTramposJob(raw: unknown): RawJobInput | null {
  const item = isRecord(raw) && isRecord(raw.opportunity)
    ? raw.opportunity
    : raw;
  if (!isRecord(item)) return null;
  const title = cleanText(item.name) || cleanText(item.title);
  const url = cleanText(item.permalink) || cleanText(item.url);
  if (!title || !url) return null;

  return {
    source: "trampos",
    sourceId: cleanText(item.id),
    title,
    company: cleanText(item.company_name) || cleanText(item.company) ||
      undefined,
    description: "",
    url,
    applyUrl: url,
    contactEmails: [],
    postedAt: tramposDate(item.published_at),
    raw,
  };
}

export async function scrapeTrampos(
  query: ScraperQuery,
): Promise<JobPosting[]> {
  const limit = Math.max(1, Math.min(query.limit ?? 50, 100));
  try {
    const collected: RawJobInput[] = [];
    for (let page = 1; page <= MAX_PAGES; page++) {
      const url = queryUrl(TRAMPOS_API, { page });
      const payload = await fetchJson<unknown>(url, { timeoutMs: 30_000 });
      if (!Array.isArray(payload) || !payload.length) break;
      collected.push(
        ...payload
          .map((item) => normalizeTramposJob(item))
          .filter((job): job is RawJobInput => job !== null),
      );
      // Stop polling early once enough keyword matches are secured.
      if (filterRawKeywords(collected, query).length >= limit) break;
    }

    const selected = filterRawKeywords(collected, query).slice(0, limit);
    const enriched = await Promise.all(
      selected.map((job) => enrichFromDetail(job)),
    );
    return await makeJobs(enriched);
  } catch (error) {
    console.warn(`[trampos] ${formatError(error)}`);
    return [];
  }
}

async function enrichFromDetail(job: RawJobInput): Promise<RawJobInput> {
  try {
    const html = await fetchText(job.url, { timeoutMs: 30_000 });
    for (const entry of extractJSONLD(html)) {
      if (!isRecord(entry) || entry["@type"] !== "JobPosting") continue;
      const description = stripHtml(cleanText(entry.description));
      if (!description) return job;
      return {
        ...job,
        description,
        company: cleanText(job.company) ||
          (isRecord(entry.hiringOrganization)
            ? cleanText(entry.hiringOrganization.name)
            : undefined) ||
          job.company,
        location: tramposLocation(entry) || job.location,
        remote: /remoto|remote/i.test(
          `${tramposLocation(entry)} ${job.location ?? ""}`,
        ) || job.remote,
        postedAt: cleanText(entry.datePosted) || job.postedAt,
        contactEmails: extractContactEmails(description, entry),
        tags: employmentTypeTags(entry),
      };
    }
    return job;
  } catch {
    return job;
  }
}

function tramposLocation(entry: Record<string, unknown>): string {
  const locations = Array.isArray(entry.jobLocation)
    ? entry.jobLocation
    : entry.jobLocation
    ? [entry.jobLocation]
    : [];
  for (const loc of locations) {
    if (!isRecord(loc)) continue;
    const address = isRecord(loc.address) ? loc.address : loc;
    const parts = [
      cleanText(address.addressLocality),
      cleanText(address.addressRegion),
      cleanText(address.addressCountry),
    ].filter(Boolean);
    if (parts.length) return parts.join(", ");
  }
  return cleanText(entry.joblocationtype) === "TELECOMMUTE" ? "Remote" : "";
}

function employmentTypeTags(entry: Record<string, unknown>): string[] {
  const value = entry.employmentType;
  if (Array.isArray(value)) return value.map((item) => cleanText(item));
  return [cleanText(value)].filter(Boolean);
}

/** `2026-12-10 16:54:12 -0300` -> ISO-8601 so `isoDate` parses reliably. */
function tramposDate(value: unknown): string | undefined {
  const raw = cleanText(value);
  if (!raw) return undefined;
  const match = raw.match(
    /^(\d{4}-\d{2}-\d{2})[ ](\d{2}:\d{2}:\d{2})\s*([+-]\d{2})(\d{2})$/,
  );
  if (!match) return raw;
  return `${match[1]}T${match[2]}${match[3]}:${match[4]}`;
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
