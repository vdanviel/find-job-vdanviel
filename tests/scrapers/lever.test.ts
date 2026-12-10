import { assertEquals } from "jsr:@std/assert";
import {
  DEFAULT_LEVER_COMPANIES,
  normalizeLeverJob,
} from "../../src/scrapers/lever.ts";

// Objective: a complete Lever posting maps to a RawJobInput.
Deno.test("normalizeLeverJob maps a full posting payload", () => {
  // Arrange
  const raw = {
    id: "abc-123",
    text: "Analytics Engineer",
    hostedUrl: "https://jobs.lever.co/metabase/abc-123",
    applyUrl: "https://jobs.lever.co/metabase/abc-123/apply",
    categories: {
      location: "Remote - North America",
      team: "Engineering",
      department: "Data",
      commitment: "Full-time",
      allLocations: ["Remote - North America"],
    },
    descriptionPlain: "Build pipelines",
    createdAt: 1765000000000,
    workplaceType: "remote",
    country: "US",
  };

  // Act
  const result = normalizeLeverJob(raw, "metabase");

  // Assert
  assertEquals(result?.source, "lever");
  assertEquals(result?.sourceId, "abc-123");
  assertEquals(result?.title, "Analytics Engineer");
  assertEquals(result?.company, "metabase");
  assertEquals(result?.url, "https://jobs.lever.co/metabase/abc-123");
  assertEquals(
    result?.applyUrl,
    "https://jobs.lever.co/metabase/abc-123/apply",
  );
  assertEquals(result?.description, "Build pipelines");
  assertEquals(result?.location, "Remote - North America");
  assertEquals(result?.country, "US");
  assertEquals(result?.remote, true);
  assertEquals(result?.postedAt, 1765000000000);
  assertEquals(result?.tags, ["Engineering", "Data", "Full-time", "remote"]);
});

// Objective: postings without title/url are rejected.
Deno.test("normalizeLeverJob returns null without title or url", () => {
  // Arrange & Act & Assert
  assertEquals(
    normalizeLeverJob({ hostedUrl: "https://jobs.lever.co/x/1" }, "metabase"),
    null,
  );
  assertEquals(normalizeLeverJob({ text: "Engineer" }, "metabase"), null);
  assertEquals(normalizeLeverJob(undefined, "metabase"), null);
});

// Objective: curated defaults exist, are unique, and exclude the test board.
Deno.test("DEFAULT_LEVER_COMPANIES is non-empty without duplicates or leverdemo", () => {
  // Arrange & Act & Assert
  assertEquals(DEFAULT_LEVER_COMPANIES.length > 0, true);
  assertEquals(
    new Set(DEFAULT_LEVER_COMPANIES).size,
    DEFAULT_LEVER_COMPANIES.length,
  );
  assertEquals(DEFAULT_LEVER_COMPANIES.includes("leverdemo"), false);
});
