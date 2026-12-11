import type { JobPosting, ScraperQuery } from "./types.ts";
import { queryVariants, scrapeLinkedJobs } from "./htmlListing.ts";
import { getList } from "../config/env.ts";

export async function scrapeKenoby(query: ScraperQuery): Promise<JobPosting[]> {
  const companies = readCompanyURLs(
    "KENOBY_COMPANIES",
    (slug) => `https://${slug}.kenoby.com`,
    ["/vagas", "/jobs"],
  );
  if (!companies.length) return [];

  const keyword = queryVariants(query, 1)[0];
  const results: JobPosting[] = [];
  for (const company of companies) {
    const listingUrls = keyword
      ? [company.url, `${company.url}/?search=${encodeURIComponent(keyword)}`]
      : [company.url];
    results.push(
      ...await scrapeLinkedJobs({
        source: "kenoby",
        listingUrls,
        // Require a detail segment after the listing prefix so bare listing
        // links (/vagas, /jobs) are not mistaken for specific postings.
        linkMatcher:
          /\/(job|jobs|vaga|vagas|career|careers|positions?)(?:\/[^/\s?#]+|[-_][^/\s?#]+)/i,
        query: query.query,
        limit: Math.max(1, Math.ceil((query.limit ?? 30) / companies.length)),
        country: "Brazil",
        company: company.slug,
      }),
    );
    if (results.length >= (query.limit ?? 30)) break;
  }
  return results.slice(0, query.limit ?? 30);
}

export function readCompanyURLs(
  envName: string,
  slugToURL: (slug: string) => string,
  suffixes: string[] = [],
): Array<{ slug: string; url: string }> {
  return getList(envName).map((value) => {
    if (value.startsWith("http://") || value.startsWith("https://")) {
      const slug = new URL(value).hostname.split(".")[0];
      return { slug, url: value.replace(/\/+$/, "") };
    }
    const base = slugToURL(value).replace(/\/+$/, "");
    // Public Kenoby boards commonly expose jobs at the root. Keep first suffix
    // optional by relying on listing scan at root; suffixes are tried by callers
    // when needed.
    void suffixes;
    return { slug: value, url: base };
  });
}
