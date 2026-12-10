import type { JobPosting, ScraperQuery } from "./types.ts";
import { scrapeLinkedJobs } from "./htmlListing.ts";
import { getList } from "../config/env.ts";

/**
 * Curated defaults, validated live 2026-12-10: each tenant listing page
 * (`https://{slug}.pandape.infojobs.com.br/`) exposed SSR vacancy cards
 * linking to `/Detail/{id}` pages (movida and gruposrm exposed 20 links,
 * ebam 3). Pandapé is a per-company ATS with no central board/API, so
 * tenants are configured like Kenoby companies. `PANDAPE_COMPANIES`
 * overrides this list (bare slugs or full tenant URLs).
 */
export const DEFAULT_PANDAPE_COMPANIES = [
  "movida",
  "gruposrm",
  "ebam",
];

export async function scrapePandape(
  query: ScraperQuery,
): Promise<JobPosting[]> {
  const limit = Math.max(1, Math.min(query.limit ?? 30, 100));
  const companies = readPandapeCompanies();
  if (!companies.length) return [];

  const results: JobPosting[] = [];
  for (const company of companies) {
    results.push(
      ...await scrapeLinkedJobs({
        source: "pandape",
        listingUrls: [company.url],
        linkMatcher: /\/Detail\/\d+/i,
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

function readPandapeCompanies(): Array<{ slug: string; url: string }> {
  const envCompanies = getList("PANDAPE_COMPANIES")
    .map((value) => value.trim())
    .filter(Boolean);
  const values = envCompanies.length ? envCompanies : DEFAULT_PANDAPE_COMPANIES;
  return values.map((value) => {
    if (value.startsWith("http://") || value.startsWith("https://")) {
      let slug = value;
      try {
        slug = new URL(value).hostname.split(".")[0] ?? value;
      } catch {
        slug = value;
      }
      return { slug, url: value.replace(/\/+$/, "") };
    }
    return {
      slug: value,
      url: `https://${value}.pandape.infojobs.com.br`,
    };
  });
}
