import type { JobPosting, ScraperQuery } from "./types.ts";
import { queryVariants, scrapeLinkedJobs } from "./htmlListing.ts";
import { queryUrl } from "../utils/http.ts";

const BASE_URL = "https://programathor.com.br";

export async function scrapeProgramathor(
  query: ScraperQuery,
): Promise<JobPosting[]> {
  const limit = Math.max(1, Math.min(query.limit ?? 30, 50));
  const keyword = queryVariants(query, 1)[0] ?? "";
  const listingUrls = keyword
    ? [
      queryUrl(`${BASE_URL}/jobs`, { search: keyword }),
      queryUrl(`${BASE_URL}/jobs`, { query: keyword }),
      `${BASE_URL}/jobs?search=${encodeURIComponent(keyword)}`,
    ]
    : [`${BASE_URL}/jobs`];

  return await scrapeLinkedJobs({
    source: "programathor",
    listingUrls,
    linkMatcher: /programathor\.com\.br\/jobs\/|\/jobs\//i,
    query: query.query,
    limit,
    country: "Brazil",
  });
}
