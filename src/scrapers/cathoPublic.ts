import type { JobPosting, ScraperQuery } from "./types.ts";
import { queryVariants, scrapeLinkedJobs } from "./htmlListing.ts";
import { queryUrl } from "../utils/http.ts";

const BASE_URL = "https://www.catho.com.br";

export async function scrapeCathoPublic(
  query: ScraperQuery,
): Promise<JobPosting[]> {
  const limit = Math.max(1, Math.min(query.limit ?? 30, 50));
  const keyword = queryVariants(query, 1)[0] ?? "";
  const slugKeyword = keyword
    ? `${encodeURIComponent(keyword).replace(/%20/g, "-")}/`
    : "";
  const listingUrls = keyword
    ? [
      `${BASE_URL}/vagas/${slugKeyword}`,
      queryUrl(`${BASE_URL}/vagas`, { q: keyword }),
      queryUrl(`${BASE_URL}/vagas`, { query: keyword }),
      `${BASE_URL}/vagas`,
    ]
    : [`${BASE_URL}/vagas`, `${BASE_URL}/vagas-de-emprego`];

  return await scrapeLinkedJobs({
    source: "catho-public",
    listingUrls,
    linkMatcher: /\/(vagas?|jobs?|job)\//i,
    query: query.query,
    limit,
    country: "Brazil",
  });
}
