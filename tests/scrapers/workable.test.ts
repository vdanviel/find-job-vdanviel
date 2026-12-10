import { assertEquals } from "jsr:@std/assert";
import { normalizeWorkableJob } from "../../src/scrapers/workable.ts";

// Objective: a complete cross-search Workable listing maps to a RawJobInput.
Deno.test("normalizeWorkableJob maps a full listing payload", () => {
  // Arrange
  const raw = {
    id: "7df6aa22-b6e5-4841-9e9f-e8034d34fcda",
    title: "Senior C++/Python Software Engineer",
    url: "https://jobs.workable.com/view/abc",
    company: { title: "OMP", website: "https://omp.example" },
    location: { city: "Leuven", subregion: "Flanders", countryName: "Belgium" },
    workplace: "remote",
    employmentType: "Full-time",
    department: "Engineering",
    description: "<p>Build planners</p>",
    requirementsSection: "<p>Python and C++</p>",
    benefitsSection: "",
    created: "2026-12-01T10:00:00Z",
  };

  // Act
  const result = normalizeWorkableJob(raw);

  // Assert
  assertEquals(result?.source, "workable");
  assertEquals(result?.sourceId, "7df6aa22-b6e5-4841-9e9f-e8034d34fcda");
  assertEquals(result?.title, "Senior C++/Python Software Engineer");
  assertEquals(result?.company, "OMP");
  assertEquals(result?.url, "https://jobs.workable.com/view/abc");
  assertEquals(result?.description, "Build planners Python and C++");
  assertEquals(result?.location, "Leuven, Flanders, Belgium");
  assertEquals(result?.remote, true);
  assertEquals(result?.postedAt, "2026-12-01T10:00:00Z");
  assertEquals(result?.tags?.includes("Full-time"), true);
});

// Objective: listings without title/url are rejected.
Deno.test("normalizeWorkableJob returns null without title or url", () => {
  // Arrange & Act & Assert
  assertEquals(normalizeWorkableJob({ url: "https://x.example/j/1" }), null);
  assertEquals(normalizeWorkableJob({ title: "Engineer" }), null);
  assertEquals(normalizeWorkableJob(null), null);
  assertEquals(normalizeWorkableJob("x"), null);
});
