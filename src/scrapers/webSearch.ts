import type { JobPosting, ScraperQuery } from "./types.ts";
import { makeJob } from "./job.ts";
import { extractContactEmails } from "./contactExtractor.ts";
import { extractLinks, extractMainText, extractTitle } from "./html.ts";
import { queryVariants } from "./htmlListing.ts";
import { fetchWithTimeout } from "../utils/http.ts";
import { cleanText, uniq } from "../utils/text.ts";
import { getEnv } from "../config/env.ts";

export interface WebSearchResult {
  title: string;
  url: string;
  description?: string;
  publishedAt?: string;
}

export async function scrapeWebSearch(
  query: ScraperQuery,
): Promise<JobPosting[]> {
  const limit = Math.max(1, Math.min(query.limit ?? 30, 50));
  const keywords = queryVariants(query, 4).join(" ");
  if (!keywords) return [];
  const provider = getEnv("WEB_SEARCH_PROVIDER").toLowerCase() ||
    (getEnv("BRAVE_SEARCH_API_KEY")
      ? "brave"
      : getEnv("TAVILY_API_KEY")
      ? "tavily"
      : "custom");
  const apiKey = getEnv("WEB_SEARCH_API_KEY") ||
    getEnv("BRAVE_SEARCH_API_KEY") || getEnv("TAVILY_API_KEY");
  const template = getEnv("WEB_SEARCH_URL_TEMPLATE");
  if (!apiKey && !template) return [];

  const targetedQuery =
    `${keywords} (site:boards.greenhouse.io OR site:jobs.lever.co OR site:jobs.ashbyhq.com OR inurl:careers OR inurl:jobs OR recruiting OR hiring OR email)`;

  try {
    let results: WebSearchResult[] = [];
    if (provider === "brave") {
      results = await braveSearch(targetedQuery, limit, apiKey);
    } else if (provider === "tavily") {
      results = await tavilySearch(targetedQuery, limit, apiKey);
    } else if (template) {
      results = await customTemplateSearch(
        template,
        targetedQuery,
        limit,
        apiKey,
      );
    }

    return await scrapeSearchResults(results.slice(0, limit));
  } catch (error) {
    console.warn(`[webSearch] ${formatError(error)}`);
    return [];
  }
}

async function braveSearch(
  query: string,
  count: number,
  apiKey: string,
): Promise<WebSearchResult[]> {
  const url = `https://api.search.brave.com/res/v1/web/search?q=${
    encodeURIComponent(query)
  }&count=${count}`;
  const response = await fetchWithTimeout(url, {
    headers: { Accept: "application/json", "X-Subscription-Token": apiKey },
  });
  if (!response.ok) {
    throw new Error(
      `Brave Search HTTP ${response.status}: ${await response.text().catch(() =>
        ""
      )}`,
    );
  }
  const data = await response.json() as {
    web?: {
      results?: Array<
        { title?: string; url?: string; description?: string; age?: string }
      >;
    };
  };
  return (data.web?.results ?? [])
    .filter((result) => result.url)
    .map((result) => ({
      title: cleanText(result.title) || result.url!,
      url: result.url!,
      description: result.description,
      publishedAt: result.age,
    }));
}

async function tavilySearch(
  query: string,
  maxResults: number,
  apiKey: string,
): Promise<WebSearchResult[]> {
  const response = await fetchWithTimeout("https://api.tavily.com/search", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
    },
    body: JSON.stringify({
      query,
      search_depth: "basic",
      max_results: maxResults,
      include_answer: false,
      include_raw_content: false,
    }),
  });
  if (!response.ok) {
    throw new Error(
      `Tavily HTTP ${response.status}: ${await response.text().catch(() =>
        ""
      )}`,
    );
  }
  const data = await response.json() as {
    results?: Array<
      {
        title?: string;
        url?: string;
        content?: string;
        published_date?: string;
      }
    >;
  };
  return (data.results ?? [])
    .filter((result) => result.url)
    .map((result) => ({
      title: cleanText(result.title) || result.url!,
      url: result.url!,
      description: result.content,
      publishedAt: result.published_date,
    }));
}

async function customTemplateSearch(
  template: string,
  query: string,
  count: number,
  apiKey: string,
): Promise<WebSearchResult[]> {
  const encoded = encodeURIComponent(query);
  const url = template
    .replaceAll("{query}", encoded)
    .replaceAll("{q}", encoded)
    .replaceAll("{count}", String(count))
    .replaceAll("{apiKey}", apiKey);
  const response = await fetchWithTimeout(url, {
    headers: {
      Accept: "application/json,text/html;q=0.8",
      ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
    },
  });
  if (!response.ok) {
    throw new Error(
      `Custom web search HTTP ${response.status}: ${await response.text().catch(
        () => "",
      )}`,
    );
  }
  const body = await response.text();
  try {
    return extractResultsFromJSON(JSON.parse(body)).slice(0, count);
  } catch {
    return extractLinks(body, url).map((link) => ({
      title: link.text,
      url: link.href,
    })).slice(0, count);
  }
}

function extractResultsFromJSON(value: unknown): WebSearchResult[] {
  if (Array.isArray(value)) {
    return value.map(toWebSearchResult).filter(Boolean) as WebSearchResult[];
  }
  if (typeof value !== "object" || value === null) return [];
  const record = value as Record<string, unknown>;
  const nestedPaths = [
    "results",
    "items",
    "organic",
    "organic_results",
    "hits",
  ];
  for (const key of nestedPaths) {
    const nested = record[key];
    if (Array.isArray(nested)) {
      return nested.map(toWebSearchResult).filter(Boolean) as WebSearchResult[];
    }
  }
  if (isRecord(record.web)) return extractResultsFromJSON(record.web);
  return [];
}

function toWebSearchResult(value: unknown): WebSearchResult | null {
  if (typeof value !== "object" || value === null) return null;
  const record = value as Record<string, unknown>;
  const url = cleanText(record.url ?? record.link ?? record.href);
  if (!url) return null;
  return {
    title: cleanText(record.title ?? record.name ?? record.heading) || url,
    url,
    description: cleanText(
      record.description ?? record.snippet ?? record.content ?? record.text,
    ),
    publishedAt: cleanText(
      record.publishedAt ?? record.published_at ?? record.date,
    ),
  };
}

async function scrapeSearchResults(
  results: WebSearchResult[],
): Promise<JobPosting[]> {
  const uniqueResults = uniq(results.map((result) => result.url)).slice(0, 50);
  const output: JobPosting[] = [];

  // Fetch result pages in small parallel batches (was fully sequential,
  // which let this one scraper stall the whole search for minutes).
  const batchSize = 5;
  for (let i = 0; i < uniqueResults.length; i += batchSize) {
    const batch = uniqueResults.slice(i, i + batchSize);
    const settled = await Promise.allSettled(
      batch.map((url) =>
        scrapeSearchResult(results.find((item) => item.url === url)!, url)
      ),
    );
    for (const result of settled) {
      if (result.status === "fulfilled" && result.value) {
        output.push(result.value);
      }
    }
  }
  return output;
}

async function scrapeSearchResult(
  result: WebSearchResult,
  url: string,
): Promise<JobPosting | null> {
  try {
    const response = await fetchWithTimeout(url);
    if (response.ok) {
      const html = await response.text();
      const description = extractMainText(html) || result.description || "";
      const contactEmails = extractContactEmails(
        description,
        html,
        result.description ?? "",
        url,
      );
      return await makeJob({
        source: "web-search",
        title: extractTitle(html) || result.title,
        description,
        url,
        applyUrl: url,
        contactEmails,
        remote: /remote|remoto|remota/i.test(
          `${result.title} ${description}`,
        ),
        postedAt: result.publishedAt,
        raw: result,
      });
    }
  } catch {
    // Keep indexed snippets when a target site blocks scraping.
  }

  return await makeJob({
    source: "web-search",
    title: result.title,
    description: result.description ?? "",
    url,
    contactEmails: extractContactEmails(
      result.description ?? "",
      result.title,
      url,
    ),
    postedAt: result.publishedAt,
    raw: result,
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function formatError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export async function webSearchJobs(
  query: ScraperQuery,
): Promise<JobPosting[]> {
  return await scrapeWebSearch(query);
}
