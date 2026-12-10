import { assertEquals } from "jsr:@std/assert";
import {
  DEFAULT_RECRUITEE_COMPANIES,
  normalizeRecruiteeJob,
} from "../../src/scrapers/recruitee.ts";

// Objective: a complete Recruitee offer maps to a RawJobInput.
Deno.test("normalizeRecruiteeJob maps a full offer payload", () => {
  // Arrange
  const raw = {
    id: 2848612,
    guid: "nd35r",
    slug: "senior-product-data-analyst",
    title: "Senior Product Data Analyst",
    company_name: "Vandebron",
    careers_url: "https://werkenbij.vandebron.nl/o/senior-product-data-analyst",
    careers_apply_url:
      "https://werkenbij.vandebron.nl/o/senior-product-data-analyst/c/new",
    published_at: "2026-12-02 10:49:23 UTC",
    description: "<h3>About the role</h3>",
    requirements: "<p>SQL and dbt</p>",
    city: "Amsterdam",
    state_name: "Noord-Holland",
    country: "Nederland",
    country_code: "NL",
    remote: false,
    hybrid: true,
    department: "Tech",
    employment_type_code: "fulltime_permanent",
    tags: ["data"],
  };

  // Act
  const result = normalizeRecruiteeJob(raw, "vandebron");

  // Assert
  assertEquals(result?.source, "recruitee");
  assertEquals(result?.sourceId, "2848612");
  assertEquals(result?.title, "Senior Product Data Analyst");
  assertEquals(result?.company, "Vandebron");
  assertEquals(result?.url, raw.careers_url);
  assertEquals(result?.applyUrl, raw.careers_apply_url);
  assertEquals(result?.description, "About the role SQL and dbt");
  assertEquals(result?.location, "Amsterdam, Noord-Holland, Nederland");
  assertEquals(result?.country, "NL");
  assertEquals(result?.remote, false);
  assertEquals(result?.postedAt, "2026-12-02T10:49:23Z");
  assertEquals(result?.tags?.includes("Tech"), true);
});

// Objective: offers without title/url are rejected.
Deno.test("normalizeRecruiteeJob returns null without title or url", () => {
  // Arrange & Act & Assert
  assertEquals(
    normalizeRecruiteeJob({ careers_url: "https://x.example/o/1" }, "acme"),
    null,
  );
  assertEquals(normalizeRecruiteeJob({ title: "Engineer" }, "acme"), null);
  assertEquals(normalizeRecruiteeJob(null, "acme"), null);
  assertEquals(normalizeRecruiteeJob("x", "acme"), null);
});

// Objective: curated defaults exist and contain no duplicates.
Deno.test("DEFAULT_RECRUITEE_COMPANIES is non-empty without duplicates", () => {
  // Arrange & Act & Assert
  assertEquals(DEFAULT_RECRUITEE_COMPANIES.length > 0, true);
  assertEquals(
    new Set(DEFAULT_RECRUITEE_COMPANIES).size,
    DEFAULT_RECRUITEE_COMPANIES.length,
  );
  assertEquals(DEFAULT_RECRUITEE_COMPANIES.includes("vandebron"), true);
});
