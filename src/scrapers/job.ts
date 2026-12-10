import { normalizedJobKey, sha256 } from "../utils/hash.ts";
import { cleanText, isoDate, uniq } from "../utils/text.ts";
import {
  extractContactEmails,
  isValidContactEmail,
} from "./contactExtractor.ts";
import type { JobPosting, RawJobInput } from "./types.ts";

export async function makeJob(input: RawJobInput): Promise<JobPosting | null> {
  const title = cleanText(input.title);
  const url = cleanText(input.url);
  if (!title || !url) return null;

  const description = cleanText(input.description ?? "");
  const contactEmails = uniq([
    ...(input.contactEmails ?? []),
    ...(input.contactEmail ? [input.contactEmail] : []),
    ...extractContactEmails(
      description,
      input.title,
      input.company,
      input.applyUrl,
      input.url,
      input.raw,
    ),
  ]).map((email) => email.toLowerCase()).filter(isValidContactEmail);
  const sourceId = input.sourceId ? cleanText(input.sourceId) : undefined;
  const id = input.id ?? await sha256(
    normalizedJobKey([
      input.source,
      sourceId,
      url,
      title,
      input.company,
      input.location,
    ]),
  );

  return {
    id,
    source: input.source,
    sourceId,
    title,
    company: cleanText(input.company) || undefined,
    description,
    url,
    applyUrl: cleanText(input.applyUrl) || undefined,
    contactEmail: contactEmails[0],
    contactEmails,
    location: cleanText(input.location) || undefined,
    country: cleanText(input.country) || undefined,
    remote: input.remote,
    seniority: cleanText(input.seniority) || undefined,
    language: cleanText(input.language) || undefined,
    postedAt: isoDate(input.postedAt),
    tags: input.tags ? uniq(input.tags.map(cleanText)).slice(0, 50) : undefined,
    raw: input.raw,
  };
}

export async function makeJobs(inputs: RawJobInput[]): Promise<JobPosting[]> {
  const settled = await Promise.allSettled(inputs.map(makeJob));
  const jobs: JobPosting[] = [];
  settled.forEach((result, index) => {
    if (result.status === "fulfilled") {
      if (result.value) jobs.push(result.value);
    } else {
      console.warn(
        `[${inputs[index]?.source}] makeJob failed: ${
          formatError(result.reason)
        }`,
      );
    }
  });
  return jobs;
}

function formatError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
