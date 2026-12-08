import type { JobPosting, ScraperQuery } from "./types.ts";
import { queryVariants, scrapeLinkedJobs } from "./htmlListing.ts";
import { queryUrl } from "../utils/http.ts";

const BASE_URL = "https://geekhunter.com.br";

export async function scrapeGeekHunter(
  query: ScraperQuery,
): Promise<JobPosting[]> {
  const limit = Math.max(1, Math.min(query.limit ?? 30, 50));
  const keyword = queryVariants(query, 1)[0] ?? "";
  const listingUrls = keyword
    ? [
      queryUrl(`${BASE_URL}/vagas`, { search: keyword }),
      queryUrl(`${BASE_URL}/vagas`, { query: keyword }),
      queryUrl(`${BASE_URL}/vagas`, { q: keyword }),
    ]
    : [`${BASE_URL}/vagas`];

  return await scrapeLinkedJobs({
    source: "geekhunter",
    listingUrls,
    linkMatcher: /geekhunter\.com\.br\/(vagas|jobs)\/|\/(vagas|jobs)\//i,
    query: query.query,
    limit,
    country: "Brazil",
  });
}
