import type { JobPosting, ScraperQuery } from "./types.ts";
import { queryVariants, scrapeLinkedJobs } from "./htmlListing.ts";
import { queryUrl } from "../utils/http.ts";

const BASE_URL = "https://www.infojobs.com.br";

export async function scrapeInfoJobsBr(
  query: ScraperQuery,
): Promise<JobPosting[]> {
  const limit = Math.max(1, Math.min(query.limit ?? 30, 50));
  const keyword = queryVariants(query, 1)[0] ?? "";
  const encodedKeyword = encodeURIComponent(keyword);
  const listingUrls = keyword
    ? [
      queryUrl(`${BASE_URL}/vagas-de-emprego`, { keyword }),
      queryUrl(`${BASE_URL}/vagas-de-emprego`, { q: keyword }),
      `${BASE_URL}/vagas-de-emprego/${encodedKeyword}`,
      `${BASE_URL}/vagas-de-emprego?keyword=${encodedKeyword}`,
    ]
    : [`${BASE_URL}/vagas-de-emprego`, `${BASE_URL}/vagas`];

  return await scrapeLinkedJobs({
    source: "infojobs-br",
    listingUrls,
    linkMatcher:
      /\/(vaga|vagas|job|jobs)\/|vagas-de-emprego\/.+|\/vaga-.*\.aspx/i,
    query: query.query,
    limit,
    country: "Brazil",
  });
}
