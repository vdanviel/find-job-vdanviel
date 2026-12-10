import { assertEquals } from "jsr:@std/assert";
import { normalizeFourDayWeekJob } from "../../src/scrapers/fourDayWeek.ts";

// Objective: a complete 4 Day Week job maps to a RawJobInput.
Deno.test("normalizeFourDayWeekJob maps a full listing payload", () => {
  // Arrange
  const raw = {
    id: "01a25782-b5a0-7de2-8e0c-cb70418e942e",
    slug: "senior-genai-engineer-uk-at-pigment-4bd4ce99",
    title: "Senior GenAI Engineer (UK)",
    description: "Join Pigment: the AI platform",
    url: "https://4dayweek.io/job/senior-genai-engineer-uk-at-pigment",
    category: "Engineering",
    role: "Software Engineer",
    level: "Senior",
    contract_type: "Full-time",
    schedule_type: "4_day_week",
    work_arrangement: "remote",
    locations: [{ city: "London", country: "United Kingdom" }],
    stack: [{ name: "Python" }, { name: "TypeScript" }],
    salary_min: 8000000,
    salary_currency: "GBP",
    posted_at: "2026-12-01T10:00:00Z",
    company: { id: "1", slug: "pigment", name: "Pigment" },
  };

  // Act
  const result = normalizeFourDayWeekJob(raw);

  // Assert
  assertEquals(result?.source, "4dayweek");
  assertEquals(result?.sourceId, "01a25782-b5a0-7de2-8e0c-cb70418e942e");
  assertEquals(result?.title, "Senior GenAI Engineer (UK)");
  assertEquals(result?.company, "Pigment");
  assertEquals(result?.url, raw.url);
  assertEquals(result?.description, "Join Pigment: the AI platform");
  assertEquals(result?.location, "London, United Kingdom");
  assertEquals(result?.remote, true);
  assertEquals(result?.seniority, "Senior");
  assertEquals(result?.postedAt, "2026-12-01T10:00:00Z");
  assertEquals(result?.tags?.includes("Python"), true);
});

// Objective: jobs without title/url are rejected.
Deno.test("normalizeFourDayWeekJob returns null without title or url", () => {
  // Arrange & Act & Assert
  assertEquals(normalizeFourDayWeekJob({ url: "https://x.example/j/1" }), null);
  assertEquals(normalizeFourDayWeekJob({ title: "Engineer" }), null);
  assertEquals(normalizeFourDayWeekJob(null), null);
  assertEquals(normalizeFourDayWeekJob("x"), null);
});
