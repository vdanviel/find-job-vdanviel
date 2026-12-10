import { assertEquals } from "jsr:@std/assert";
import {
  DEFAULT_BREEZY_COMPANIES,
  normalizeBreezyJob,
} from "../../src/scrapers/breezyHr.ts";

// Objective: a complete Breezy feed item maps to a RawJobInput.
Deno.test("normalizeBreezyJob maps a full feed payload", () => {
  // Arrange
  const raw = {
    id: "98323abf2296",
    friendly_id: "98323abf2296-account-exec",
    name: "Account Executive",
    url: "https://acme.breezy.hr/p/98323abf2296-account-exec",
    published_date: "2026-12-01T14:37:22.684Z",
    type: { id: "full_time", name: "Full-Time" },
    location: { name: "Chaos, FL", is_remote: false },
    locations: [
      { name: "Berlin, DE", primary: false },
      { name: "Remote - Brazil", primary: true, is_remote: true },
    ],
    department: "Sales",
    salary: "$80k",
    company: { name: "Acme", friendly_id: "acme" },
  };

  // Act
  const result = normalizeBreezyJob(raw, "acme");

  // Assert
  assertEquals(result?.source, "breezy-hr");
  assertEquals(result?.sourceId, "98323abf2296-account-exec");
  assertEquals(result?.title, "Account Executive");
  assertEquals(result?.company, "Acme");
  assertEquals(result?.url, raw.url);
  assertEquals(result?.description, "");
  assertEquals(result?.location, "Remote - Brazil");
  assertEquals(result?.remote, true);
  assertEquals(result?.postedAt, "2026-12-01T14:37:22.684Z");
  assertEquals(result?.tags?.includes("Full-Time"), true);
});

// Objective: feed items without title/url are rejected.
Deno.test("normalizeBreezyJob returns null without title or url", () => {
  // Arrange & Act & Assert
  assertEquals(
    normalizeBreezyJob({ url: "https://x.example/p/1" }, "acme"),
    null,
  );
  assertEquals(normalizeBreezyJob({ name: "Engineer" }, "acme"), null);
  assertEquals(normalizeBreezyJob(null, "acme"), null);
  assertEquals(normalizeBreezyJob("x", "acme"), null);
});

// Objective: curated defaults exist, are unique, and exclude the demo tenant.
Deno.test("DEFAULT_BREEZY_COMPANIES is non-empty without duplicates", () => {
  // Arrange & Act & Assert
  assertEquals(DEFAULT_BREEZY_COMPANIES.length > 0, true);
  assertEquals(
    new Set(DEFAULT_BREEZY_COMPANIES).size,
    DEFAULT_BREEZY_COMPANIES.length,
  );
  assertEquals(DEFAULT_BREEZY_COMPANIES.includes("breezy"), false);
});
