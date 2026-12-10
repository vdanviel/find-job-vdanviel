import { assertEquals, assertNotEquals } from "jsr:@std/assert";
import {
  DEFAULT_GREENHOUSE_BOARDS,
  greenhouseBoardToken,
  normalizeGreenhouseJob,
} from "../../src/scrapers/greenhouse.ts";

// Objective: a complete Greenhouse listing maps to a RawJobInput.
Deno.test("normalizeGreenhouseJob maps a full listing payload", () => {
  // Arrange
  const raw = {
    id: 123,
    title: "Senior Backend Engineer",
    absolute_url: "https://boards.greenhouse.io/airbnb/jobs/123",
    company_name: "Airbnb",
    location: { name: "Remote - Brazil" },
    metadata: [{ name: "Workplace Type", value: "Remote" }],
    requisition_id: "REQ-1",
    first_published: "2026-12-01T10:00:00Z",
    language: "en",
    content: "<p>Build <b>APIs</b></p>",
  };

  // Act
  const result = normalizeGreenhouseJob(raw, "airbnb");

  // Assert
  assertEquals(result?.source, "greenhouse");
  assertEquals(result?.sourceId, "123");
  assertEquals(result?.title, "Senior Backend Engineer");
  assertEquals(result?.company, "Airbnb");
  assertEquals(result?.url, "https://boards.greenhouse.io/airbnb/jobs/123");
  assertEquals(result?.description, "Build APIs");
  assertEquals(result?.location, "Remote - Brazil");
  assertEquals(result?.remote, true);
  assertEquals(result?.postedAt, "2026-12-01T10:00:00Z");
});

// Objective: listings without title/url are rejected.
Deno.test("normalizeGreenhouseJob returns null without title or url", () => {
  // Arrange & Act & Assert
  assertEquals(
    normalizeGreenhouseJob({ absolute_url: "https://x.example/j/1" }, "airbnb"),
    null,
  );
  assertEquals(normalizeGreenhouseJob({ title: "Engineer" }, "airbnb"), null);
  assertEquals(normalizeGreenhouseJob(null, "airbnb"), null);
  assertEquals(normalizeGreenhouseJob("x", "airbnb"), null);
});

// Objective: plain tokens are sanitized to lowercase trimmed tokens.
Deno.test("greenhouseBoardToken accepts plain tokens", () => {
  // Arrange & Act & Assert
  assertEquals(greenhouseBoardToken("airbnb"), "airbnb");
  assertEquals(greenhouseBoardToken("  Airbnb  "), "airbnb");
  assertEquals(greenhouseBoardToken("my-board_1"), "my-board_1");
});

// Objective: Greenhouse board URLs reduce to their board token.
Deno.test("greenhouseBoardToken accepts board URLs", () => {
  // Arrange & Act & Assert
  assertEquals(
    greenhouseBoardToken(
      "https://boards-api.greenhouse.io/v1/boards/Airbnb/jobs?content=false",
    ),
    "airbnb",
  );
  assertEquals(
    greenhouseBoardToken("https://boards.greenhouse.io/airbnb"),
    "airbnb",
  );
  assertEquals(
    greenhouseBoardToken("https://job-boards.greenhouse.io/airbnb/jobs/42"),
    "airbnb",
  );
});

// Objective: empty/invalid values yield no token.
Deno.test("greenhouseBoardToken returns empty for invalid values", () => {
  // Arrange & Act & Assert
  assertEquals(greenhouseBoardToken(""), "");
  assertEquals(greenhouseBoardToken("   "), "");
  assertEquals(greenhouseBoardToken("not a token!"), "");
  assertEquals(greenhouseBoardToken("https://"), "");
});

// Objective: curated defaults exist and contain no duplicates.
Deno.test("DEFAULT_GREENHOUSE_BOARDS is non-empty without duplicates", () => {
  // Arrange & Act & Assert
  assertEquals(DEFAULT_GREENHOUSE_BOARDS.length > 0, true);
  assertEquals(
    new Set(DEFAULT_GREENHOUSE_BOARDS).size,
    DEFAULT_GREENHOUSE_BOARDS.length,
  );
  assertEquals(DEFAULT_GREENHOUSE_BOARDS.includes("airbnb"), true);
  assertNotEquals(DEFAULT_GREENHOUSE_BOARDS.includes("nubank"), true);
});
