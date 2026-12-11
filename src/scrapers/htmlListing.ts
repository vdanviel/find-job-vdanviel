import { extractContactEmails } from "./contactExtractor.ts";
import { extractLinks, extractMainText, extractTitle } from "./html.ts";
import { makeJob } from "./job.ts";
import type { JobPosting, JobSource } from "./types.ts";
import { fetchText } from "../utils/http.ts";
import { uniq } from "../utils/text.ts";

export interface ScrapeLinkedJobsOptions {
  source: JobSource;
  listingUrls: string[];
  linkMatcher: RegExp;
  query?: string;
  limit?: number;
  country?: string;
  remote?: boolean;
  company?: string;
  location?: string;
}

export async function scrapeLinkedJobs(
  options: ScrapeLinkedJobsOptions,
): Promise<JobPosting[]> {
  const limit = Math.max(1, Math.min(options.limit ?? 20, 50));
  const discoveredLinks: Array<{ href: string; text: string }> = [];

  for (const listingUrl of options.listingUrls) {
    try {
      const html = await fetchText(listingUrl);
      const links = extractLinks(html, listingUrl)
        .filter((link) =>
          !isListingUrl(link.href, options.listingUrls) &&
          (options.linkMatcher.test(link.href) ||
            options.linkMatcher.test(link.text))
        );
      for (const link of links) {
        discoveredLinks.push({ href: link.href, text: link.text });
      }
      if (discoveredLinks.length >= limit * 3) break;
    } catch (error) {
      console.warn(`[${options.source}] listing failed: ${formatError(error)}`);
    }
  }

  const uniqueLinks = uniq(discoveredLinks.map((link) => link.href)).slice(
    0,
    Math.max(limit * 3, limit),
  );
  const jobs: JobPosting[] = [];

  for (const url of uniqueLinks) {
    if (jobs.length >= limit) break;
    const linkText = discoveredLinks.find((link) => link.href === url)?.text ??
      "";
    try {
      const html = await fetchText(url);
      const title = extractTitle(html) || linkText;
      if (!title) continue;
      const description = extractMainText(html);
      const contactEmails = extractContactEmails(description, html, url);
      const job = await makeJob({
        source: options.source,
        title,
        company: options.company,
        description,
        url,
        applyUrl: findApplyUrl(html, url) ?? url,
        contactEmails,
        location: options.location ?? extractLocation(description),
        country: options.country,
        remote: options.remote ?? inferRemote(`${title} ${description}`),
        postedAt: extractPostedAt(html, description),
        raw: { listingTitle: linkText },
      });
      if (job) jobs.push(job);
    } catch (error) {
      console.warn(
        `[${options.source}] detail failed for ${url}: ${formatError(error)}`,
      );
    }
  }

  return jobs;
}

export function keywordQuery(
  query: { query?: string; keywords: string[] },
  profileRole?: string,
): string {
  return query.query?.trim() || query.keywords[0]?.trim() ||
    profileRole?.trim() || "";
}

export function queryVariants(
  query: { query?: string; keywords: string[] },
  max = 3,
): string[] {
  const values = query.query?.trim()
    ? [query.query.trim(), ...query.keywords]
    : query.keywords;
  return uniq(values.map((value) => value.trim()).filter(Boolean)).slice(
    0,
    max,
  );
}

/**
 * True when a discovered link is the listing/search page itself (same origin
 * and path, ignoring query/fragment and trailing slashes) rather than a
 * specific posting on it. Boards link back to their listing from the nav,
 * and treating that link as a job surfaces listing URLs as "postings".
 */
export function isListingUrl(
  candidate: string,
  listingUrls: readonly string[],
): boolean {
  const normalize = (value: string): string => {
    try {
      const url = new URL(value);
      return `${url.origin}${url.pathname.replace(/\/+$/, "")}`;
    } catch {
      return value.replace(/\/+$/, "");
    }
  };
  const target = normalize(candidate);
  return listingUrls.some((listingUrl) => normalize(listingUrl) === target);
}

function findApplyUrl(html: string, baseUrl: string): string | undefined {
  const links = extractLinks(html, baseUrl);
  return links.find((link) =>
    /apply|candidat|inscrev|job_app|jobs\/apply|lever\.co|greenhouse\.io|ashbyhq\.com/i
      .test(link.href)
  )?.href;
}

function extractLocation(text: string): string | undefined {
  const match = text.match(
    /(?:location|localiza(?:ç|c)(?:ã|a)o|cidade|regi(?:ã|a)o)\s*[:\-]\s*([^\n|.;]{2,100})/i,
  );
  return match?.[1]?.trim();
}

function extractPostedAt(
  html: string,
  description: string,
): string | undefined {
  const datePublished = html.match(/"datePosted"\s*:\s*"([^"]+)"/i)?.[1] ??
    html.match(/<time\b[^>]*datetime=["']([^"']+)["'][^>]*>/i)?.[1] ??
    description.match(
      /(?:posted|published|publicad[ao])\s*(?:at|on|em)?\s*[:\-]?\s*([0-9]{4}-[0-9]{2}-[0-9]{2})/i,
    )?.[1];
  return datePublished;
}

function inferRemote(text: string): boolean {
  return /\b(remote|remoto|remota|home office|work from home|worldwide|anywhere)\b/i
    .test(text);
}

function formatError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
