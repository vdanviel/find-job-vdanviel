import { scrapeArbeitnow } from "./arbeitnow.ts";
import { scrapeAshby } from "./ashby.ts";
import { extractContactEmails } from "./contactExtractor.ts";
import { scrapeBreezyHr } from "./breezyHr.ts";
import { scrapeFeedz } from "./feedz.ts";
import { scrapeFourDayWeek } from "./fourDayWeek.ts";
import { scrapeGeekHunter } from "./geekhunter.ts";
import { scrapeGetOnBoard } from "./getOnBoard.ts";
import { scrapeGitHubBrasil } from "./githubBrasil.ts";
import { scrapeGreenhouse } from "./greenhouse.ts";
import { scrapeGupy } from "./gupy.ts";
import { scrapeHackerNews } from "./hackerNews.ts";
import { scrapeHimalayas } from "./himalayas.ts";
import { scrapeInfoJobsBr } from "./infojobsBr.ts";
import { scrapeInhire } from "./inhire.ts";
import { scrapeJobicy } from "./jobicy.ts";
import { scrapeKenoby } from "./kenoby.ts";
import { scrapeLever } from "./lever.ts";
import { scrapePandape } from "./pandape.ts";
import { scrapeProgramathor } from "./programathor.ts";
import { scrapeRecruitee } from "./recruitee.ts";
import { scrapeRemoteOK } from "./remoteok.ts";
import { scrapeRemotive } from "./remotive.ts";
import { scrapeSmartRecruiters } from "./smartRecruiters.ts";
import { scrapeSolides } from "./solides.ts";
import { scrapeTeamtailor } from "./teamtailor.ts";
import { scrapeTrampos } from "./trampos.ts";
import { scrapeWeWorkRemotely } from "./weworkremotely.ts";
import { scrapeWebSearch } from "./webSearch.ts";
import { scrapeWorkable } from "./workable.ts";
import { scrapeWorkingNomads } from "./workingNomads.ts";
import type { JobPosting, Scraper, ScraperQuery } from "./types.ts";
import {
  buildSearchKeywords,
  type CandidateProfile,
} from "../services/profile/ProfileExtractor.ts";
import { env } from "../config/env.ts";
import { cleanText } from "../utils/text.ts";

export class ScraperManager {
  constructor(private readonly scrapers: Scraper[] = createDefaultScrapers()) {}

  async search(query: ScraperQuery): Promise<JobPosting[]> {
    const limit = Math.max(1, query.limit ?? 50);
    const keywords = query.keywords.map(cleanText).filter(Boolean);
    const perScraperLimit = Math.max(
      5,
      Math.min(30, Math.ceil(limit / Math.max(1, this.scrapers.length / 4))),
    );
    const scraperQuery: ScraperQuery = {
      ...query,
      keywords,
      limit: perScraperLimit,
    };

    const settled = await Promise.allSettled(
      this.scrapers.map(async (scraper) => {
        try {
          const jobs = await scraper.search(scraperQuery);
          console.info(`[scraper:${scraper.name}] ${jobs.length} jobs`);
          return jobs;
        } catch (error) {
          console.warn(
            `[scraper:${scraper.name}] failed: ${formatError(error)}`,
          );
          return [];
        }
      }),
    );

    const jobs = settled.flatMap((result) =>
      result.status === "fulfilled" ? result.value : []
    );
    try {
      return normalizeAndDedupeJobs(jobs, query).slice(0, limit);
    } catch (error) {
      console.warn(
        `[scrapers] normalize failed: ${
          formatError(error)
        }; returning unnormalized jobs.`,
      );
      return jobs.slice(0, limit);
    }
  }

  async fetchAll(query: ScraperQuery): Promise<JobPosting[]> {
    return await this.search(query);
  }

  async searchForProfile(
    profile: CandidateProfile,
    query?: string,
    limit = 50,
    location?: string,
  ): Promise<JobPosting[]> {
    try {
      return await this.search({
        keywords: buildSearchKeywords(profile, query),
        query,
        profile,
        limit,
        location: location ?? profile.preferredLocations[0],
        language: profile.languages[0]?.replace(/\s*[-—].*$/, "").trim(),
        maxAgeDays: query ? undefined : env.MAX_AGE_DAYS,
      });
    } catch (error) {
      console.warn(
        `[scrapers] searchForProfile failed: ${formatError(error)}`,
      );
      return [];
    }
  }
}

export function createDefaultScrapers(): Scraper[] {
  return [
    // Brazil
    scraper("gupy", "gupy", scrapeGupy),
    scraper("solides", "solides", scrapeSolides),
    scraper("kenoby", "kenoby", scrapeKenoby),
    scraper("feedz", "feedz", scrapeFeedz),
    scraper("programathor", "programathor", scrapeProgramathor),
    scraper("geekhunter", "geekhunter", scrapeGeekHunter),
    scraper("githubBrasil", "github-brasil", scrapeGitHubBrasil),
    scraper("infojobsBr", "infojobs-br", scrapeInfoJobsBr),
    scraper("inhire", "inhire", scrapeInhire),
    scraper("pandape", "pandape", scrapePandape),
    scraper("trampos", "trampos", scrapeTrampos),
    scraper("getOnBoard", "get-on-board", scrapeGetOnBoard),
    // International / global remote
    scraper("remotive", "remotive", scrapeRemotive),
    scraper("arbeitnow", "arbeitnow", scrapeArbeitnow),
    scraper("jobicy", "jobicy", scrapeJobicy),
    scraper("remoteok", "remoteok", scrapeRemoteOK),
    scraper("weworkremotely", "weworkremotely", scrapeWeWorkRemotely),
    scraper("webSearch", "web-search", scrapeWebSearch),
    scraper("himalayas", "himalayas", scrapeHimalayas),
    scraper("workingNomads", "working-nomads", scrapeWorkingNomads),
    scraper("fourDayWeek", "4dayweek", scrapeFourDayWeek),
    // ATS boards (global; env-overridable company lists) + Hacker News
    scraper("greenhouse", "greenhouse", scrapeGreenhouse),
    scraper("lever", "lever", scrapeLever),
    scraper("ashby", "ashby", scrapeAshby),
    scraper("workable", "workable", scrapeWorkable),
    scraper("smartRecruiters", "smartrecruiters", scrapeSmartRecruiters),
    scraper("breezyHr", "breezy-hr", scrapeBreezyHr),
    scraper("recruitee", "recruitee", scrapeRecruitee),
    scraper("teamtailor", "teamtailor", scrapeTeamtailor),
    scraper("hackerNews", "hacker-news", scrapeHackerNews),
  ];
}

function scraper(
  name: string,
  source: string,
  search: (query: ScraperQuery) => Promise<JobPosting[]>,
): Scraper {
  return { name, source, search };
}

export function normalizeAndDedupeJobs(
  jobs: JobPosting[],
  query: ScraperQuery = { keywords: [] },
): JobPosting[] {
  const output: JobPosting[] = [];

  for (const rawJob of jobs) {
    const contactEmails = extractContactEmails(
      rawJob.contactEmails ?? [],
      rawJob.contactEmail ?? "",
      rawJob.description,
      rawJob.raw,
      rawJob.url,
      rawJob.applyUrl,
    );
    const job: JobPosting = {
      ...rawJob,
      title: cleanText(rawJob.title),
      description: cleanText(rawJob.description),
      contactEmails,
      contactEmail: contactEmails[0],
    };
    if (!job.title || !job.url) continue;
    if (query.maxAgeDays && !isRecent(job.postedAt, query.maxAgeDays)) continue;

    const keys = jobKeys(job);
    const existingIndex = output.findIndex((existing) =>
      jobKeys(existing).some((key) => keys.includes(key))
    );

    if (existingIndex === -1) {
      output.push(job);
      continue;
    }

    const existing = output[existingIndex];
    const mergedContacts = extractContactEmails(
      existing.contactEmails ?? [],
      job.contactEmails ?? [],
    );
    output[existingIndex] = {
      ...existing,
      contactEmails: mergedContacts,
      contactEmail: mergedContacts[0],
      description: existing.description.length >= job.description.length
        ? existing.description
        : job.description,
      raw: existing.raw ?? job.raw,
    };
  }

  return output;
}

function jobKeys(job: JobPosting): string[] {
  const keys = [`id:${job.id}`];
  const normalizedURL = normalizeURL(job.url);
  if (normalizedURL) keys.push(`url:${normalizedURL}`);
  const titleKey = `${job.title} ${job.company ?? ""}`.toLowerCase().replace(
    /\s+/g,
    " ",
  ).trim();
  if (titleKey) keys.push(`title:${titleKey}`);
  return keys;
}

function normalizeURL(value: string): string {
  try {
    const url = new URL(value);
    url.hash = "";
    for (const param of [...url.searchParams.keys()]) {
      if (
        param.startsWith("utm_") ||
        ["fbclid", "gclid", "ref", "source"].includes(param)
      ) url.searchParams.delete(param);
    }
    return url.toString().replace(/\/$/, "");
  } catch {
    return value.trim().toLowerCase();
  }
}

function isRecent(postedAt: string | undefined, maxAgeDays: number): boolean {
  if (!postedAt) return true; // Many public boards omit dates; don't discard them.
  const timestamp = new Date(postedAt).getTime();
  if (Number.isNaN(timestamp)) return true;
  return timestamp >= Date.now() - maxAgeDays * 24 * 60 * 60 * 1000;
}

function formatError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
