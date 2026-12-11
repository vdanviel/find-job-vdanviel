import { assert, assertEquals } from "jsr:@std/assert";
import {
  createDefaultScrapers,
  normalizeAndDedupeJobs,
  ScraperManager,
} from "../../src/scrapers/ScraperManager.ts";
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

// Objective: blocked scrapers stay gone; conditional scrapers stay registered.
Deno.test("createDefaultScrapers excludes removed, keeps conditional", () => {
  // Arrange & Act
  const scrapers = createDefaultScrapers();
  const names = scrapers.map((scraper) => scraper.name);
  const sources = scrapers.map((scraper) => scraper.source);

  // Assert
  assertEquals(scrapers.length, 32);
  assert(!names.includes("cathoPublic"));
  assert(!sources.includes("catho-public"));
  assert(names.includes("jobicy"));
  assert(names.includes("kenoby"));
  assert(names.includes("feedz"));
  assert(names.includes("webSearch"));
  assert(names.includes("greenhouse"));
  assert(names.includes("lever"));
  assert(names.includes("ashby"));
  assert(names.includes("hackerNews"));
  assert(names.includes("workable"));
  assert(names.includes("smartRecruiters"));
  assert(names.includes("breezyHr"));
  assert(names.includes("recruitee"));
  assert(names.includes("teamtailor"));
  assert(names.includes("inhire"));
  assert(names.includes("pandape"));
  assert(names.includes("trampos"));
  assert(names.includes("getOnBoard"));
  assert(names.includes("himalayas"));
  assert(names.includes("workingNomads"));
  assert(names.includes("fourDayWeek"));
  assert(names.includes("adzuna"));
  assert(names.includes("jsearch"));
  assert(sources.includes("greenhouse"));
  assert(sources.includes("lever"));
  assert(sources.includes("ashby"));
  assert(sources.includes("hacker-news"));
  assert(sources.includes("smartrecruiters"));
  assert(sources.includes("breezy-hr"));
  assert(sources.includes("inhire"));
  assert(sources.includes("get-on-board"));
  assert(sources.includes("working-nomads"));
  assert(sources.includes("4dayweek"));
  assert(sources.includes("adzuna"));
  assert(sources.includes("jsearch"));
});

Deno.test("search returns jobs from working scrapers when one scraper fails", async () => {
  // Arrange
  const manager = new ScraperManager([
    {
      name: "broken",
      source: "test",
      search: async () => {
        throw new Error("boom");
      },
    },
    {
      name: "good",
      source: "test",
      search:
        async () => [job({ id: "good", url: "https://company.com/jobs/good" })],
    },
  ]);

  // Act
  const result = await manager.search({ keywords: [], limit: 10 });

  // Assert
  assertEquals(result.length, 1);
  assertEquals(result[0].id, "good");
});

Deno.test("search returns empty instead of throwing when every scraper fails", async () => {
  // Arrange
  const manager = new ScraperManager([
    {
      name: "broken",
      source: "test",
      search: async () => {
        throw new Error("boom");
      },
    },
  ]);

  // Act
  const result = await manager.search({ keywords: [], limit: 10 });

  // Assert
  assertEquals(result, []);
});

Deno.test("search returns unnormalized jobs when normalization fails", async () => {
  // Arrange
  const throwingTitle = {
    toString() {
      throw new Error("title boom");
    },
  } as unknown as string;
  const manager = new ScraperManager([
    {
      name: "good",
      source: "test",
      search: async () => [
        job({
          id: "raw",
          title: throwingTitle,
          url: "https://company.com/jobs/raw",
        }),
      ],
    },
  ]);

  // Act
  const result = await manager.search({ keywords: [], limit: 10 });

  // Assert (do not read result[0].title: it still holds the throwing value)
  assertEquals(result.length, 1);
  assertEquals(result[0].id, "raw");
  assertEquals(result[0].url, "https://company.com/jobs/raw");
});

// Objective: an identical repeat search hits the short-TTL cache.
Deno.test("search caches identical queries within the TTL", async () => {
  // Arrange
  let calls = 0;
  const manager = new ScraperManager([
    {
      name: "cacheStub",
      source: "test",
      search: async () => {
        calls++;
        return [job({})];
      },
    },
  ]);

  // Act
  const first = await manager.search({
    keywords: ["cache-unique-alpha"],
    limit: 5,
  });
  const second = await manager.search({
    keywords: ["cache-unique-alpha"],
    limit: 5,
  });
  const third = await manager.search({
    keywords: ["cache-unique-beta"],
    limit: 5,
  });

  // Assert
  assertEquals(first.length, 1);
  assertEquals(second.length, 1);
  assertEquals(calls, 2); // second identical search served from cache
  assertEquals(third.length, 1);
});

// Objective: an explicit query term keeps only jobs mentioning it, even
// when the scraper returns non-matching jobs first.
Deno.test("search filters jobs by the explicit query term", async () => {
  // Arrange
  const manager = new ScraperManager([
    {
      name: "termFilterStub",
      source: "test",
      search: async () => [
        job({
          id: "python",
          title: "Python Developer",
          description: "Django role",
          url: "https://company.com/jobs/python",
        }),
        job({
          id: "js-full",
          title: "Frontend Developer",
          description: "JavaScript React role",
          url: "https://company.com/jobs/js-full",
        }),
        job({
          id: "js-alias",
          title: "JS Engineer",
          description: "Node services role",
          url: "https://company.com/jobs/js-alias",
        }),
      ],
    },
  ]);

  // Act
  const result = await manager.search({
    keywords: ["term-filter-unique"],
    query: "Javascript",
    limit: 10,
  });

  // Assert
  assertEquals(result.map((job) => job.id), ["js-full", "js-alias"]);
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
