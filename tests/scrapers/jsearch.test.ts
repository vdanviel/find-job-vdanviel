import { assertEquals } from "jsr:@std/assert";
import {
  jsearchCountry,
  normalizeJSearchJob,
} from "../../src/scrapers/jsearch.ts";

// Objective: a complete JSearch/RapidAPI result maps to a RawJobInput.
Deno.test("normalizeJSearchJob maps a full payload", () => {
  // Arrange
  const raw = {
    job_id: "abc123",
    job_title: "Backend Engineer",
    employer_name: "Acme",
    job_description: "<p>Build APIs</p>",
    job_apply_link: "https://acme.example/apply/1",
    job_job_url: "https://www.linkedin.com/jobs/view/1",
    job_publisher: "LinkedIn",
    job_is_remote: true,
    job_city: "São Paulo",
    job_country: "Brazil",
    job_posted_at_datetime: "2026-12-01T10:00:00Z",
    job_employment_types: ["FULLTIME"],
  };

  // Act
  const result = normalizeJSearchJob(raw);

  // Assert
  assertEquals(result?.source, "jsearch");
  assertEquals(result?.sourceId, "abc123");
  assertEquals(result?.title, "Backend Engineer");
  assertEquals(result?.company, "Acme");
  assertEquals(result?.url, "https://www.linkedin.com/jobs/view/1");
  assertEquals(result?.applyUrl, "https://acme.example/apply/1");
  assertEquals(result?.description, "Build APIs");
  assertEquals(result?.location, "São Paulo, Brazil");
  assertEquals(result?.country, "Brazil");
  assertEquals(result?.remote, true);
  assertEquals(result?.postedAt, "2026-12-01T10:00:00Z");
  assertEquals(result?.tags, ["LinkedIn", "FULLTIME"]);
});

// Objective: the v2 market is inferred from location/language, env wins.
Deno.test("jsearchCountry infers br and honors JSEARCH_COUNTRY", () => {
  // Arrange
  Deno.env.delete("JSEARCH_COUNTRY");

  // Act & Assert
  assertEquals(
    jsearchCountry({ keywords: [], location: "São Paulo, Brasil" }),
    "br",
  );
  assertEquals(jsearchCountry({ keywords: [], language: "pt-BR" }), "br");
  assertEquals(
    jsearchCountry({ keywords: [], location: "Austin, TX" }),
    undefined,
  );
  Deno.env.set("JSEARCH_COUNTRY", "US");
  assertEquals(
    jsearchCountry({ keywords: [], location: "Brasil" }),
    "us",
  );
  Deno.env.delete("JSEARCH_COUNTRY");
});

// Objective: listings without title/url are rejected.
Deno.test("normalizeJSearchJob returns null without title or url", () => {
  // Arrange & Act & Assert
  assertEquals(
    normalizeJSearchJob({ job_apply_link: "https://x.example/1" }),
    null,
  );
  assertEquals(normalizeJSearchJob({ job_title: "Dev" }), null);
  assertEquals(normalizeJSearchJob(null), null);
  assertEquals(normalizeJSearchJob([]), null);
});
