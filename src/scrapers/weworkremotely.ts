import type { JobPosting, RawJobInput, ScraperQuery } from "./types.ts";
import { makeJobs } from "./job.ts";
import { extractContactEmails } from "./contactExtractor.ts";
import { parseRSSItems } from "./rss.ts";
import { fetchText } from "../utils/http.ts";
import { cleanText } from "../utils/text.ts";

const WWR_RSS = "https://weworkremotely.com/remote-jobs.rss";

export async function scrapeWeWorkRemotely(
  query: ScraperQuery,
): Promise<JobPosting[]> {
  const limit = Math.max(1, Math.min(query.limit ?? 50, 100));
  try {
    const xml = await fetchText(WWR_RSS, { timeoutMs: 30_000 });
    const rawJobs: RawJobInput[] = parseRSSItems(xml).slice(0, limit * 3).map(
      (item) => {
        const { company, title } = splitCompanyTitle(item.title);
        return {
          source: "weworkremotely",
          sourceId: item.raw.guid || item.link,
          title,
          company: item.company || company,
          description: item.description,
          url: item.link,
          contactEmails: extractContactEmails(
            item.description,
            item.raw,
            item.link,
          ),
          location: item.raw.region || item.raw.category || "Remote",
          remote: true,
          postedAt: item.pubDate,
          tags: [item.category ?? "", item.raw.type ?? ""].filter(Boolean),
          raw: item.raw,
        };
      },
    );
    const jobs = await makeJobs(rawJobs);
    return filterKeywords(jobs, query).slice(0, limit);
  } catch (error) {
    console.warn(`[weworkremotely] ${formatError(error)}`);
    return [];
  }
}

function splitCompanyTitle(value: string): { company?: string; title: string } {
  const cleaned = cleanText(value);
  const match = cleaned.match(/^(.{2,100}?):\s+(.{2,200})$/);
  if (!match) return { title: cleaned };
  return { company: match[1].trim(), title: match[2].trim() };
}

function filterKeywords(jobs: JobPosting[], query: ScraperQuery): JobPosting[] {
  const raw = [...(query.keywords ?? []), query.query ?? ""].join(" ")
    .toLowerCase().trim();
  if (!raw) return jobs;
  const terms = raw.split(/[^a-z0-9+#.-]+/i).filter((term) => term.length > 2)
    .slice(0, 10);
  if (!terms.length) return jobs;
  const matching = jobs.filter((job) => {
    const haystack = `${job.title} ${job.company ?? ""} ${job.description} ${
      (job.tags ?? []).join(" ")
    }`.toLowerCase();
    return terms.some((term) => haystack.includes(term.toLowerCase()));
  });
  return matching.length ? matching : jobs;
}

function formatError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
