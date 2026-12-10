import type { JobPosting, RawJobInput, ScraperQuery } from "./types.ts";
import { makeJobs } from "./job.ts";
import { extractContactEmails } from "./contactExtractor.ts";
import { fetchJson } from "../utils/http.ts";
import { cleanText, decodeEntities, stripHtml } from "../utils/text.ts";

const HN_SEARCH_API = "https://hn.algolia.com/api/v1/search_by_date";
const HN_ITEM_API = "https://hacker-news.firebaseio.com/v0/item";

/**
 * Extracts the latest "Who is hiring" thread id from an Algolia
 * `search_by_date` payload (`tags=story,author_whoishiring`). Returns ""
 * when the payload has no usable first hit.
 */
export function extractLatestThreadId(payload: unknown): string {
  if (!isRecord(payload) || !Array.isArray(payload.hits)) return "";
  const first = payload.hits[0];
  if (!isRecord(first)) return "";
  const objectID = first.objectID;
  if (typeof objectID === "string") return objectID.trim();
  if (typeof objectID === "number") return String(objectID);
  return "";
}

/**
 * Parses a "Who is hiring" comment. The first non-empty line (truncated to
 * 200 chars) is split on `|` (or ` — `): with two or more parts the first is
 * the company and the second is the title; otherwise the whole line is the
 * title. Returns null for empty/short lines (< 10 chars).
 */
export function parseHiringCommentText(
  text: string,
): { title: string; company?: string } | null {
  const plain = decodeEntities(
    text
      .replace(/<p[^>]*>/gi, "\n")
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<[^>]+>/g, " "),
  );
  const lines = plain.split(/\r?\n/).map((line) => cleanText(line))
    .filter(Boolean);
  const firstLine = lines[0] ?? "";
  if (firstLine.length < 10) return null;
  const line = firstLine.slice(0, 200);
  const parts = splitHeader(line);
  if (parts.length >= 2) {
    return { company: parts[0], title: parts[1] };
  }
  return { title: line };
}

function splitHeader(line: string): string[] {
  if (line.includes("|")) {
    return line.split("|").map((part) => cleanText(part)).filter(Boolean);
  }
  if (line.includes(" — ")) {
    return line.split(" — ").map((part) => cleanText(part)).filter(Boolean);
  }
  return [];
}

export async function scrapeHackerNews(
  query: ScraperQuery,
): Promise<JobPosting[]> {
  const limit = Math.max(1, Math.min(query.limit ?? 50, 100));
  try {
    const searchUrl =
      `${HN_SEARCH_API}?tags=story,author_whoishiring&hitsPerPage=1`;
    const searchPayload = await fetchJson<unknown>(searchUrl, {
      timeoutMs: 30_000,
    });
    const threadId = extractLatestThreadId(searchPayload);
    if (!threadId) return [];

    const thread = await fetchJson<unknown>(
      `${HN_ITEM_API}/${threadId}.json`,
      { timeoutMs: 30_000 },
    );
    if (!isRecord(thread) || !Array.isArray(thread.kids)) return [];
    // Kids are chronological; the last `limit * 3` are the newest comments.
    const kidIds = thread.kids
      .map((kid) => cleanText(kid))
      .filter(Boolean)
      .slice(-(limit * 3));

    const settled = await Promise.allSettled(
      kidIds.map((kidId) => fetchCommentJob(kidId)),
    );
    const rawJobs = settled.flatMap((result) =>
      result.status === "fulfilled" && result.value ? [result.value] : []
    );
    const jobs = await makeJobs(rawJobs);
    return filterKeywords(jobs, query).slice(0, limit);
  } catch (error) {
    console.warn(`[hacker-news] ${formatError(error)}`);
    return [];
  }
}

async function fetchCommentJob(kidId: string): Promise<RawJobInput | null> {
  try {
    const payload = await fetchJson<unknown>(
      `${HN_ITEM_API}/${kidId}.json`,
      { timeoutMs: 30_000 },
    );
    if (!isRecord(payload)) return null;
    if (payload.deleted === true || payload.dead === true) return null;
    const commentId = cleanText(payload.id) || kidId;
    const text = typeof payload.text === "string" ? payload.text : "";
    if (!text) return null;
    const parsed = parseHiringCommentText(text);
    if (!parsed) return null;

    const url = `https://news.ycombinator.com/item?id=${commentId}`;
    return {
      source: "hacker-news",
      sourceId: commentId,
      title: parsed.title,
      company: parsed.company,
      description: stripHtml(text),
      url,
      applyUrl: url,
      contactEmails: extractContactEmails(text),
      remote: /\bREMOTE\b/i.test(text),
      postedAt: typeof payload.time === "number" ? payload.time : undefined,
      raw: payload,
    };
  } catch {
    // Per-comment isolation: one failed/deleted comment never fails the run.
    return null;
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
