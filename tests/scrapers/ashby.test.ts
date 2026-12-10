import { assertEquals } from "jsr:@std/assert";
import {
  DEFAULT_ASHBY_BOARDS,
  normalizeAshbyJob,
} from "../../src/scrapers/ashby.ts";

// Objective: a complete Ashby posting maps to a RawJobInput.
Deno.test("normalizeAshbyJob maps a full posting payload", () => {
  // Arrange
  const raw = {
    id: "job-1",
    title: "Senior Fullstack Engineer",
    department: "Product",
    team: "Engineering",
    employmentType: "FullTime",
    location: "Europe",
    workplaceType: "Remote",
    isRemote: true,
    publishedAt: "2026-12-01T10:00:00.000Z",
    jobUrl: "https://jobs.ashbyhq.com/linear/job-1",
    applyUrl: "https://jobs.ashbyhq.com/linear/job-1/application",
    descriptionHtml: "<p>Build <i>product</i></p>",
  };

  // Act
  const result = normalizeAshbyJob(raw, "linear");

  // Assert
  assertEquals(result?.source, "ashby");
  assertEquals(result?.sourceId, "job-1");
  assertEquals(result?.title, "Senior Fullstack Engineer");
  assertEquals(result?.company, "linear");
  assertEquals(result?.url, "https://jobs.ashbyhq.com/linear/job-1");
  assertEquals(result?.description, "Build product");
  assertEquals(result?.location, "Europe");
  assertEquals(result?.remote, true);
  assertEquals(result?.postedAt, "2026-12-01T10:00:00.000Z");
  assertEquals(result?.tags, ["Product", "Engineering", "FullTime", "Remote"]);
});

// Objective: postings without title/url are rejected.
Deno.test("normalizeAshbyJob returns null without title or url", () => {
  // Arrange & Act & Assert
  assertEquals(
    normalizeAshbyJob({ jobUrl: "https://jobs.ashbyhq.com/x/1" }, "linear"),
    null,
  );
  assertEquals(normalizeAshbyJob({ title: "Engineer" }, "linear"), null);
  assertEquals(normalizeAshbyJob(42, "linear"), null);
});

// Objective: curated defaults exist and contain no duplicates.
Deno.test("DEFAULT_ASHBY_BOARDS is non-empty without duplicates", () => {
  // Arrange & Act & Assert
  assertEquals(DEFAULT_ASHBY_BOARDS.length > 0, true);
  assertEquals(
    new Set(DEFAULT_ASHBY_BOARDS).size,
    DEFAULT_ASHBY_BOARDS.length,
  );
  assertEquals(DEFAULT_ASHBY_BOARDS.includes("ashby"), true);
});
