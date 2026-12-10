import { assertEquals } from "jsr:@std/assert";
import { normalizeWorkingNomadsJob } from "../../src/scrapers/workingNomads.ts";

// Objective: a complete Working Nomads job maps to a RawJobInput.
Deno.test("normalizeWorkingNomadsJob maps a full listing payload", () => {
  // Arrange
  const raw = {
    url: "https://www.workingnomads.com/job/go/2087212/",
    title: "Senior Vue Developer",
    company_name: "lemon.io",
    category_name: "Development",
    tags: "vuejs,typescript,javascript",
    location: "Europe, Latin America & the Caribbean",
    pub_date: "2026-12-10T08:12:10-05:00",
    description: "<p>Vue role</p>",
  };

  // Act
  const result = normalizeWorkingNomadsJob(raw);

  // Assert
  assertEquals(result?.source, "working-nomads");
  assertEquals(result?.sourceId, "2087212");
  assertEquals(result?.title, "Senior Vue Developer");
  assertEquals(result?.company, "lemon.io");
  assertEquals(result?.url, raw.url);
  assertEquals(result?.description, "Vue role");
  assertEquals(result?.location, "Europe, Latin America & the Caribbean");
  assertEquals(result?.remote, true);
  assertEquals(result?.postedAt, "2026-12-10T08:12:10-05:00");
  assertEquals(result?.tags, [
    "Development",
    "vuejs",
    "typescript",
    "javascript",
  ]);
});

// Objective: jobs without title/url (e.g. sentinel rows) are rejected.
Deno.test("normalizeWorkingNomadsJob returns null without title or url", () => {
  // Arrange & Act & Assert
  assertEquals(
    normalizeWorkingNomadsJob({ url: "https://x.example/job/go/1/" }),
    null,
  );
  assertEquals(normalizeWorkingNomadsJob({ title: "Engineer" }), null);
  assertEquals(normalizeWorkingNomadsJob(null), null);
  assertEquals(normalizeWorkingNomadsJob({ legal: "text" }), null);
});
