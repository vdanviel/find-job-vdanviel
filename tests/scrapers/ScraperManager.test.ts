import { assertEquals } from "jsr:@std/assert";
import { normalizeAndDedupeJobs } from "../../src/scrapers/ScraperManager.ts";
import type { JobPosting } from "../../src/scrapers/types.ts";

function job(overrides: Partial<JobPosting>): JobPosting {
  return {
    id: crypto.randomUUID(),
    source: "test",
    title: "Senior Developer",
    company: "Company",
    description: "TypeScript role",
    url: "https://company.com/jobs/1",
    contactEmails: [],
    ...overrides,
  };
}

Deno.test("deduplicates by URL and merges contact emails", () => {
  const merged = normalizeAndDedupeJobs([
    job({ id: "a", contactEmails: ["hr@company.com"], description: "short" }),
    job({
      id: "b",
      contactEmails: ["recruiting@company.com"],
      description: "a longer description",
      url: "https://company.com/jobs/1?utm_source=x",
    }),
  ]);
  assertEquals(merged.length, 1);
  assertEquals(merged[0].description, "a longer description");
  assertEquals(
    merged[0].contactEmails?.sort(),
    ["hr@company.com", "recruiting@company.com"].sort(),
  );
});

Deno.test("filters blocked contact emails", () => {
  const result = normalizeAndDedupeJobs([
    job({
      contactEmails: [
        "noreply@company.com",
        "support@company.com",
        "hr@company.com",
      ],
    }),
  ]);
  assertEquals(result[0].contactEmails, ["hr@company.com"]);
});
