import type { JobPosting, RawJobInput, ScraperQuery } from "./types.ts";
import { mapWithConcurrency, scraperConcurrency } from "./concurrency.ts";
import { makeJobs } from "./job.ts";
import { extractContactEmails } from "./contactExtractor.ts";
import { fetchJson } from "../utils/http.ts";
import { cleanText, stripHtml } from "../utils/text.ts";
import { getList } from "../config/env.ts";

const GREENHOUSE_API = "https://boards-api.greenhouse.io/v1/boards";

/**
 * Curated defaults, validated live 2026-12-10 (each returned >0 jobs with
 * `content=false`). Dropped: shopify/notion/hubspot (404), nubank (0 jobs),
 * ramp (only 1 job, too fragile). `GREENHOUSE_BOARDS` overrides this list.
 */
export const DEFAULT_GREENHOUSE_BOARDS = [
  "airbnb",
  "stripe",
  "cloudflare",
  "figma",
  "discord",
  "reddit",
  "datadog",
  "coinbase",
  "mercury",
];

/**
 * Accepts a plain board token or a Greenhouse board URL
 * (`.../boards/{token}`, `boards.greenhouse.io/{token}`) and returns the
 * sanitized lowercase token, or "" when the value is not a valid token.
 */
export function greenhouseBoardToken(value: string): string {
  const trimmed = value.trim().toLowerCase();
  if (!trimmed) return "";
  let candidate = trimmed;
  if (trimmed.includes("://")) {
    try {
      const url = new URL(trimmed);
      const segments = url.pathname.split("/").filter(Boolean);
      const boardsIndex = segments.indexOf("boards");
      candidate = boardsIndex >= 0
        ? segments[boardsIndex + 1] ?? ""
        : segments[0] ?? "";
    } catch {
      return "";
    }
  } else if (trimmed.includes("/")) {
    const segments = trimmed.split("/").filter(Boolean);
    const boardsIndex = segments.indexOf("boards");
    candidate = boardsIndex >= 0
      ? segments[boardsIndex + 1] ?? ""
      : segments[0]?.includes(".")
      ? segments[1] ?? ""
      : segments[0] ?? "";
  }
  candidate = candidate.split(/[?#]/)[0] ?? "";
  return /^[a-z0-9][a-z0-9_-]*$/.test(candidate) ? candidate : "";
}

export function normalizeGreenhouseJob(
  raw: unknown,
  company: string,
): RawJobInput | null {
  if (!isRecord(raw)) return null;
  const title = cleanText(raw.title);
  const url = cleanText(raw.absolute_url);
  if (!title || !url) return null;

  const content = typeof raw.content === "string" ? raw.content : "";
  const location = greenhouseLocation(raw);
  const workplaceType = metadataValue(raw.metadata, /workplace type/i);
  const requisition = cleanText(raw.requisition_id);
  const remote = /remote/i.test(
    `${location} ${workplaceType}`,
  );

  return {
    source: "greenhouse",
    sourceId: cleanText(raw.id),
    title,
    company: cleanText(raw.company_name) || cleanText(company) || undefined,
    description: content ? stripHtml(content) : "",
    url,
    applyUrl: url,
    contactEmails: content ? extractContactEmails(content, raw) : [],
    location: location || undefined,
    remote,
    language: cleanText(raw.language) || undefined,
    postedAt: cleanText(raw.first_published) ||
      cleanText(raw.updated_at) || undefined,
    tags: [
      workplaceType,
      requisition ? `req:${requisition}` : "",
    ].filter(Boolean),
    raw,
  };
}

export async function scrapeGreenhouse(
  query: ScraperQuery,
): Promise<JobPosting[]> {
  const limit = Math.max(1, Math.min(query.limit ?? 50, 100));
  const envBoards = getList("GREENHOUSE_BOARDS")
    .map(greenhouseBoardToken)
    .filter(Boolean);
  const boards = envBoards.length ? envBoards : DEFAULT_GREENHOUSE_BOARDS;
  const perBoard = Math.max(1, Math.ceil(limit / boards.length));

  const settled = await mapWithConcurrency(
    boards,
    scraperConcurrency(),
    (board) => scrapeBoard(board, query, perBoard),
  );
  const jobs = settled.flatMap((result) =>
    result.status === "fulfilled" ? result.value : []
  );
  return jobs.slice(0, limit);
}

async function scrapeBoard(
  board: string,
  query: ScraperQuery,
  perBoard: number,
): Promise<JobPosting[]> {
  try {
    // Phase 1: list without content (avoids MBs of HTML for the whole board),
    // keyword-filter on title/location/company, then take a per-board slice.
    const listUrl = `${GREENHOUSE_API}/${board}/jobs?content=false`;
    const listPayload = await fetchJson<unknown>(listUrl, {});
    const listed = listJobs(listPayload)
      .map((raw) => normalizeGreenhouseJob(raw, board))
      .filter((job): job is RawJobInput => job !== null);
    const selected = filterRawKeywords(listed, query).slice(0, perBoard);

    // Phase 2: fetch content=true only for the selected jobs. A failed
    // detail request keeps the list job with an empty description.
    const detailed = await Promise.all(
      selected.map(async (job) => {
        if (!job.sourceId) return job;
        try {
          const detailUrl =
            `${GREENHOUSE_API}/${board}/jobs/${job.sourceId}?content=true`;
          const detailPayload = await fetchJson<unknown>(detailUrl, {});
          return normalizeGreenhouseJob(detailPayload, board) ?? job;
        } catch {
          return job;
        }
      }),
    );
    return await makeJobs(detailed);
  } catch (error) {
    console.warn(
      `[greenhouse] board ${board} failed: ${formatError(error)}`,
    );
    return [];
  }
}

function listJobs(payload: unknown): unknown[] {
  if (!isRecord(payload) || !Array.isArray(payload.jobs)) return [];
  return payload.jobs;
}

function greenhouseLocation(raw: Record<string, unknown>): string {
  const name = isRecord(raw.location)
    ? cleanText(raw.location.name)
    : cleanText(raw.location);
  // Boards like Cloudflare report only "Hybrid" here; the real city lives in
  // the "Job Posting Location" metadata when present.
  if (/^(hybrid|in-office|in office|remote)$/i.test(name)) {
    const metaLocation = metadataValue(raw.metadata, /job posting location/i);
    if (metaLocation) return metaLocation;
  }
  return name;
}

function metadataValue(metadata: unknown, namePattern: RegExp): string {
  if (!Array.isArray(metadata)) return "";
  for (const entry of metadata) {
    if (!isRecord(entry)) continue;
    if (!namePattern.test(cleanText(entry.name))) continue;
    return flattenMetadataValue(entry.value);
  }
  return "";
}

function flattenMetadataValue(value: unknown): string {
  if (typeof value === "string" || typeof value === "number") {
    return cleanText(value);
  }
  if (Array.isArray(value)) {
    return value.map((item) => cleanText(item)).filter(Boolean).join(", ");
  }
  return "";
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
  // Keep the unfiltered pool when nothing matches (arbeitnow precedent).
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
