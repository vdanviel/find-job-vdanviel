import type { JobPosting, RawJobInput, ScraperQuery } from "./types.ts";
import { makeJobs } from "./job.ts";
import { extractContactEmails } from "./contactExtractor.ts";
import { fetchJson } from "../utils/http.ts";
import { cleanText, stripHtml } from "../utils/text.ts";
import { queryVariants } from "./htmlListing.ts";
import { getEnv, getList } from "../config/env.ts";

const GITHUB_SEARCH_ISSUES = "https://api.github.com/search/issues";
const DEFAULT_REPOSITORIES = [
  "backend-br/vagas",
  "frontend-br/vagas",
  "react-brasil/vagas",
  "phpdevbr/vagas",
  "qa-brasil/vagas",
  "androiddevbr/vagas",
];

interface GitHubIssue {
  id?: number;
  number?: number;
  title?: string;
  body?: string | null;
  html_url?: string;
  url?: string;
  created_at?: string;
  updated_at?: string;
  repository_url?: string;
  user?: { login?: string };
  labels?: Array<{ name?: string } | string>;
}

interface GitHubSearchResponse {
  items?: GitHubIssue[];
  total_count?: number;
}

export async function scrapeGitHubBrasil(
  query: ScraperQuery,
): Promise<JobPosting[]> {
  const repositories = getList("GITHUB_JOB_REPOSITORIES");
  const repos = repositories.length ? repositories : DEFAULT_REPOSITORIES;
  const keywords = queryVariants(query, 1);
  const keyword = keywords[0] ?? "";
  const perRepo = Math.max(
    1,
    Math.min(5, Math.ceil((query.limit ?? 30) / repos.length)),
  );
  const rawJobs: RawJobInput[] = [];

  const headers: Record<string, string> = {
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
  };
  const githubToken = getEnv("GITHUB_TOKEN");
  if (githubToken) headers.Authorization = `Bearer ${githubToken}`;

  for (const repo of repos) {
    try {
      const q = [`repo:${repo}`, "is:issue", "is:open", keyword].filter(Boolean)
        .join(" ");
      const url = `${GITHUB_SEARCH_ISSUES}?q=${
        encodeURIComponent(q)
      }&sort=created&order=desc&per_page=${perRepo}`;
      const response = await fetchJson<GitHubSearchResponse>(url, {
        headers,
        timeoutMs: 30_000,
      });
      for (const issue of response.items ?? []) {
        const title = cleanText(issue.title);
        const htmlURL = cleanText(issue.html_url ?? issue.url);
        if (!title || !htmlURL) continue;
        const body = issue.body ?? "";
        const contactEmails = extractContactEmails(body, title, issue, repo);
        rawJobs.push({
          source: "github-brasil",
          sourceId: cleanText(issue.id ?? `${repo}#${issue.number}`),
          title,
          company: inferCompany(body, repo),
          description: stripHtml(body),
          url: htmlURL,
          applyUrl: contactEmails[0] ? `mailto:${contactEmails[0]}` : htmlURL,
          contactEmails,
          location: inferLocation(body),
          country: "Brazil",
          remote: /remoto|remote|remota|home office/i.test(`${title}\n${body}`),
          postedAt: issue.created_at,
          tags: [
            ...(issue.labels ?? []).map((label) =>
              typeof label === "string" ? label : label.name ?? ""
            ),
            repo,
          ].filter(Boolean),
          raw: issue,
        });
      }
    } catch (error) {
      console.warn(
        `[github-brasil] search failed for ${repo}: ${formatError(error)}`,
      );
    }
    if (rawJobs.length >= (query.limit ?? 30)) break;
  }

  const jobs = await makeJobs(rawJobs);
  return jobs.slice(0, query.limit ?? 30);
}

export function inferCompany(body: string, repo: string): string {
  const match = body.match(
    /(?:empresa|company|companhia)\s*[:\-]\s*([^\n\r.;]{2,100})/i,
  );
  return cleanText(match?.[1]) || repo.split("/")[0] || "Unknown";
}

export function inferLocation(body: string): string | undefined {
  const match = body.match(
    /(?:localiza(?:ç|c)(?:ã|a)o|localizacao|location|cidade)\s*[:\-]\s*([^\n\r.;]{2,100})/i,
  );
  return cleanText(match?.[1]) || undefined;
}

function formatError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
