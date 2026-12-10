import type { JobPosting, RawJobInput, ScraperQuery } from "./types.ts";
import { makeJobs } from "./job.ts";
import { extractContactEmails } from "./contactExtractor.ts";
import { fetchJson, queryUrl } from "../utils/http.ts";
import { cleanText, stripHtml } from "../utils/text.ts";
import { queryVariants } from "./htmlListing.ts";

const WORKABLE_SEARCH = "https://jobs.workable.com/api/v1/jobs";

/**
 * Cross-employer public search, validated live 2026-12-10:
 * `GET /api/v1/jobs?query=python` returned thousands of results with full
 * descriptions (no auth). The per-account widget endpoint
 * (`apply.workable.com/api/v1/widget/accounts/{slug}?details=true`) also
 * works (e.g. `huggingface` returned 9 jobs), but most probed accounts
 * (notion, figma, linear, mercury...) currently publish 0 jobs there, so
 * keyword search across every employer fits the CV-driven pipeline better.
 */
export function normalizeWorkableJob(raw: unknown): RawJobInput | null {
  if (!isRecord(raw)) return null;
  const title = cleanText(raw.title);
  const url = cleanText(raw.url);
  if (!title || !url) return null;

  const company = isRecord(raw.company)
    ? cleanText(raw.company.title) || cleanText(raw.company.name)
    : cleanText(raw.company);
  const location = workableLocation(raw);
  const workplace = cleanText(raw.workplace);
  const description = stripHtml(
    [
      cleanText(raw.description),
      cleanText(raw.requirementsSection),
      cleanText(raw.benefitsSection),
    ].filter(Boolean).join("\n"),
  );

  return {
    source: "workable",
    sourceId: cleanText(raw.id),
    title,
    company: company || undefined,
    description,
    url,
    applyUrl: url,
    contactEmails: extractContactEmails(description, raw),
    location: location || undefined,
    remote: workplace.toLowerCase() === "remote" || /remote/i.test(location),
    postedAt: cleanText(raw.created) || cleanText(raw.updated) || undefined,
    tags: [
      cleanText(raw.employmentType),
      cleanText(raw.department),
      workplace,
    ].filter(Boolean),
    raw,
  };
}

export async function scrapeWorkable(
  query: ScraperQuery,
): Promise<JobPosting[]> {
  const limit = Math.max(1, Math.min(query.limit ?? 50, 100));
  const keywords = queryVariants(query, 3);
  const searchTerms = keywords.length ? keywords : [""];
  const perKeyword = Math.max(1, Math.ceil(limit / searchTerms.length));
  const rawJobs: RawJobInput[] = [];

  for (const keyword of searchTerms) {
    try {
      const url = queryUrl(WORKABLE_SEARCH, {
        query: keyword || undefined,
        limit: perKeyword,
      });
      const payload = await fetchJson<unknown>(url, { timeoutMs: 30_000 });
      rawJobs.push(
        ...listJobs(payload)
          .map((job) => normalizeWorkableJob(job))
          .filter((job): job is RawJobInput => job !== null),
      );
      if (rawJobs.length >= limit) break;
    } catch (error) {
      console.warn(
        `[workable] search failed for ${keyword || "all"}: ${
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

function workableLocation(raw: Record<string, unknown>): string {
  if (isRecord(raw.location)) {
    const loc = raw.location;
    const parts = [
      cleanText(loc.city),
      cleanText(loc.subregion) || cleanText(loc.region) ||
      cleanText(loc.state),
      cleanText(loc.countryName) || cleanText(loc.country),
    ].filter(Boolean);
    if (parts.length) return parts.join(", ");
  }
  if (Array.isArray(raw.locations)) {
    for (const entry of raw.locations) {
      if (!isRecord(entry)) continue;
      const parts = [
        cleanText(entry.city),
        cleanText(entry.region) || cleanText(entry.state),
        cleanText(entry.country) || cleanText(entry.countryName),
      ].filter(Boolean);
      if (parts.length) return parts.join(", ");
    }
  }
  return cleanText(raw.location);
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
