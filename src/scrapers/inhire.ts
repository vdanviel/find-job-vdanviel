import type { JobPosting, ScraperQuery } from "./types.ts";
import { queryVariants, scrapeLinkedJobs } from "./htmlListing.ts";
import { queryUrl } from "../utils/http.ts";

const BASE_URL = "https://inhire.app";

export async function scrapeInhire(query: ScraperQuery): Promise<JobPosting[]> {
  const limit = Math.max(1, Math.min(query.limit ?? 20, 50));
  const terms = queryVariants(query, 3);
  const keyword = terms[0] ?? "";
  const searchTerm = encodeURIComponent(keyword);
  const listingUrls = keyword
    ? [
      queryUrl(`${BASE_URL}/jobs`, { query: keyword }),
      queryUrl(`${BASE_URL}/jobs`, { search: keyword }),
      `${BASE_URL}/search?q=${searchTerm}`,
      `${BASE_URL}/jobs`,
    ]
    : [`${BASE_URL}/jobs`, `${BASE_URL}/vagas`, `${BASE_URL}`];

  return await scrapeLinkedJobs({
    source: "inhire",
    listingUrls,
    linkMatcher:
      /\/(job|jobs|vaga|vagas|career|careers|oportunidade|positions?)(\/|-|_|$)|inhire\.app\/[^\s"']*(job|vaga)/i,
    query: query.query,
    limit,
    country: "Brazil",
  });
}
