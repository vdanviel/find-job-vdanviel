import { assertEquals } from "jsr:@std/assert";
import {
  DEFAULT_TEAMTAILOR_HOSTS,
  normalizeTeamtailorJob,
  teamtailorHost,
} from "../../src/scrapers/teamtailor.ts";

// Objective: a complete Teamtailor JSON Feed item maps to a RawJobInput.
Deno.test("normalizeTeamtailorJob maps a full feed item", () => {
  // Arrange
  const raw = {
    id: "e72e8d71-0cba-46ac-867d-c0d674bcb31f",
    title: "Web Content Lead",
    url: "https://career.teamtailor.com/jobs/8848061-web-content-lead",
    date_published: "2026-12-07T11:31:06+01:00",
    content_html: "<p>Lead content</p>",
    _jobposting: {
      "@type": "JobPosting",
      title: "Web Content Lead",
      description: "<p>Lead content strategy</p>",
      datePosted: "2026-12-07",
      employmentType: "FULL_TIME",
      identifier: { "@type": "PropertyValue", value: "8848061" },
      hiringOrganization: { name: "Teamtailor" },
      jobLocation: [{
        address: {
          addressLocality: "Stockholm",
          addressRegion: "Stockholm",
          addressCountry: "SE",
        },
      }],
    },
  };

  // Act
  const result = normalizeTeamtailorJob(raw, "career.teamtailor.com");

  // Assert
  assertEquals(result?.source, "teamtailor");
  assertEquals(result?.sourceId, "8848061");
  assertEquals(result?.title, "Web Content Lead");
  assertEquals(result?.company, "Teamtailor");
  assertEquals(result?.url, raw.url);
  assertEquals(result?.description, "Lead content strategy");
  assertEquals(result?.location, "Stockholm, Stockholm, SE");
  assertEquals(result?.postedAt, "2026-12-07T11:31:06+01:00");
  assertEquals(result?.tags, ["FULL_TIME"]);
});

// Objective: feed items without title/url are rejected.
Deno.test("normalizeTeamtailorJob returns null without title or url", () => {
  // Arrange & Act & Assert
  assertEquals(
    normalizeTeamtailorJob({ url: "https://x.example/jobs/1" }, "h.example"),
    null,
  );
  assertEquals(
    normalizeTeamtailorJob({ title: "Engineer" }, "h.example"),
    null,
  );
  assertEquals(normalizeTeamtailorJob(null, "h.example"), null);
});

// Objective: bare slugs expand, full hostnames/URLs pass through as hosts.
Deno.test("teamtailorHost accepts slugs and hostnames", () => {
  // Arrange & Act & Assert
  assertEquals(teamtailorHost("polestar"), "polestar.teamtailor.com");
  assertEquals(
    teamtailorHost("careers.acme.com"),
    "careers.acme.com",
  );
  assertEquals(
    teamtailorHost("https://careers.acme.com/jobs"),
    "careers.acme.com",
  );
  assertEquals(teamtailorHost(""), "");
});

// Objective: curated defaults exist and contain no duplicates.
Deno.test("DEFAULT_TEAMTAILOR_HOSTS is non-empty without duplicates", () => {
  // Arrange & Act & Assert
  assertEquals(DEFAULT_TEAMTAILOR_HOSTS.length > 0, true);
  assertEquals(
    new Set(DEFAULT_TEAMTAILOR_HOSTS).size,
    DEFAULT_TEAMTAILOR_HOSTS.length,
  );
});
