import type { CandidateProfile } from "../services/profile/ProfileExtractor.ts";

export type JobSource =
  | "gupy"
  | "solides"
  | "kenoby"
  | "feedz"
  | "programathor"
  | "geekhunter"
  | "github-brasil"
  | "infojobs-br"
  | "remotive"
  | "arbeitnow"
  | "jobicy"
  | "remoteok"
  | "weworkremotely"
  | "web-search"
  | "greenhouse"
  | "lever"
  | "ashby"
  | "hacker-news"
  | "workable"
  | "smartrecruiters"
  | "breezy-hr"
  | "recruitee"
  | "teamtailor"
  | "inhire"
  | "pandape"
  | "trampos"
  | "get-on-board"
  | "himalayas"
  | "working-nomads"
  | "4dayweek"
  | "adzuna"
  | "jsearch"
  | string;

export interface JobPosting {
  /** Stable internal id, usually a SHA-256 key. */
  id: string;
  source: JobSource;
  sourceId?: string;
  title: string;
  company?: string;
  description: string;
  url: string;
  applyUrl?: string;
  contactEmail?: string;
  contactEmails?: string[];
  location?: string;
  country?: string;
  remote?: boolean;
  seniority?: string;
  language?: string;
  postedAt?: string;
  tags?: string[];
  raw?: unknown;
}

export interface ScraperQuery {
  /** Keywords dynamically derived from data/cv.md plus optional user query. */
  keywords: string[];
  query?: string;
  profile?: CandidateProfile;
  limit?: number;
  maxAgeDays?: number;
  location?: string;
  language?: string;
}

export interface Scraper {
  name: string;
  source: JobSource;
  search(query: ScraperQuery): Promise<JobPosting[]>;
}

export interface RawJobInput {
  id?: string;
  sourceId?: string;
  source: JobSource;
  title: string;
  company?: string;
  description?: string;
  url: string;
  applyUrl?: string;
  contactEmail?: string;
  contactEmails?: string[];
  location?: string;
  country?: string;
  remote?: boolean;
  seniority?: string;
  language?: string;
  postedAt?: string | number;
  tags?: string[];
  raw?: unknown;
}
