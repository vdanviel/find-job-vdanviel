import { assertEquals } from "jsr:@std/assert";
import {
  DEFAULT_SMARTRECRUITERS_COMPANIES,
  normalizeSmartRecruitersJob,
} from "../../src/scrapers/smartRecruiters.ts";

// Objective: a complete SmartRecruiters detail payload maps to a RawJobInput.
Deno.test("normalizeSmartRecruitersJob maps a detail payload", () => {
  // Arrange
  const raw = {
    id: "744000166453320",
    name: "Game Designer Assistant",
    postingUrl:
      "https://jobs.smartrecruiters.com/Ubisoft2/744000166453320-game-designer",
    applyUrl:
      "https://jobs.smartrecruiters.com/Ubisoft2/744000166453320-game-designer/apply",
    company: { identifier: "Ubisoft2", name: "Ubisoft" },
    location: { fullLocation: "Paris, IDF, France", remote: false },
    department: { label: "Design" },
    typeOfEmployment: { label: "Full-time" },
    releasedDate: "2026-12-10T13:24:35.128Z",
    jobAd: {
      sections: {
        companyDescription: { title: "Company", text: "<p>Ubisoft</p>" },
        jobDescription: { title: "Role", text: "<p>Design games</p>" },
        qualifications: { title: "Skills", text: "<p>Game design</p>" },
      },
    },
  };

  // Act
  const result = normalizeSmartRecruitersJob(raw, "Ubisoft2");

  // Assert
  assertEquals(result?.source, "smartrecruiters");
  assertEquals(result?.sourceId, "744000166453320");
  assertEquals(result?.title, "Game Designer Assistant");
  assertEquals(result?.company, "Ubisoft");
  assertEquals(
    result?.url,
    "https://jobs.smartrecruiters.com/Ubisoft2/744000166453320-game-designer",
  );
  assertEquals(result?.description, "Ubisoft Design games Game design");
  assertEquals(result?.location, "Paris, IDF, France");
  assertEquals(result?.remote, false);
  assertEquals(result?.postedAt, "2026-12-10T13:24:35.128Z");
  assertEquals(result?.tags?.includes("Design"), true);
});

// Objective: list payloads (no postingUrl) fall back to the public job URL.
Deno.test("normalizeSmartRecruitersJob builds the public URL for list payloads", () => {
  // Arrange & Act
  const result = normalizeSmartRecruitersJob(
    {
      id: "123",
      name: "Engineer",
      company: { identifier: "BoschGroup", name: "Bosch" },
      location: { city: "Berlin", country: "de", remote: true },
    },
    "BoschGroup",
  );

  // Assert
  assertEquals(result?.url, "https://jobs.smartrecruiters.com/BoschGroup/123");
  assertEquals(result?.remote, true);
  assertEquals(result?.location, "Berlin, de");
});

// Objective: listings without title/url are rejected.
Deno.test("normalizeSmartRecruitersJob returns null without title or url", () => {
  // Arrange & Act & Assert
  assertEquals(normalizeSmartRecruitersJob({ name: "Engineer" }, ""), null);
  assertEquals(normalizeSmartRecruitersJob(null, "Ubisoft2"), null);
  assertEquals(normalizeSmartRecruitersJob("x", "Ubisoft2"), null);
});

// Objective: curated defaults exist and contain no duplicates.
Deno.test("DEFAULT_SMARTRECRUITERS_COMPANIES is non-empty without duplicates", () => {
  // Arrange & Act & Assert
  assertEquals(DEFAULT_SMARTRECRUITERS_COMPANIES.length > 0, true);
  assertEquals(
    new Set(DEFAULT_SMARTRECRUITERS_COMPANIES).size,
    DEFAULT_SMARTRECRUITERS_COMPANIES.length,
  );
  assertEquals(DEFAULT_SMARTRECRUITERS_COMPANIES.includes("Ubisoft2"), true);
});
