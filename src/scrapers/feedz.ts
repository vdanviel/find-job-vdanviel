import type { JobPosting, ScraperQuery } from "./types.ts";
import { queryVariants, scrapeLinkedJobs } from "./htmlListing.ts";
import { readCompanyURLs } from "./kenoby.ts";

export async function scrapeFeedz(query: ScraperQuery): Promise<JobPosting[]> {
  const companies = readCompanyURLs(
    "FEEDZ_COMPANIES",
    (slug) => `https://${slug}.feedz.com.br`,
  );
  if (!companies.length) return [];

  const keyword = queryVariants(query, 1)[0];
  const results: JobPosting[] = [];
  const limit = query.limit ?? 30;

  for (const company of companies) {
    const vagasURL = `${company.url}/vagas`;
    const listingUrls = keyword
      ? [
        `${vagasURL}?search=${encodeURIComponent(keyword)}`,
        `${vagasURL}?query=${encodeURIComponent(keyword)}`,
        vagasURL,
      ]
      : [vagasURL];
    results.push(
      ...await scrapeLinkedJobs({
        source: "feedz",
        listingUrls,
        linkMatcher: /\/vagas?\/|\/jobs?\/|\/job\/|\/vaga\//i,
        query: query.query,
        limit: Math.max(1, Math.ceil(limit / companies.length)),
        country: "Brazil",
        company: company.slug,
      }),
    );
    if (results.length >= limit) break;
  }
  return results.slice(0, limit);
}
