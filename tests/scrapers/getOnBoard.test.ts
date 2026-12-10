import { assertEquals } from "jsr:@std/assert";
import { normalizeGetOnBoardJob } from "../../src/scrapers/getOnBoard.ts";

// Objective: a complete Get on Board JSON:API item maps to a RawJobInput.
Deno.test("normalizeGetOnBoardJob maps a full listing payload", () => {
  // Arrange
  const raw = {
    id: "semi-senior-backend-golang-23people-remote",
    type: "job",
    attributes: {
      title: "Semi Senior Developer Back-end Golang",
      description: "<p>Build APIs</p>",
      remote: true,
      remote_modality: "Remote",
      countries: ["BR"],
      category_name: "Programming",
      seniority: "Senior",
      tags: ["golang"],
      published_at: 1767225600,
      location_cities: ["São Paulo"],
      location_regions: [],
      company: {
        data: { attributes: { name: "23people", country: "BR" } },
      },
    },
    links: {
      public_url:
        "https://www.getonbrd.com/jobs/semi-senior-backend-golang-23people-remote",
    },
  };

  // Act
  const result = normalizeGetOnBoardJob(raw);

  // Assert
  assertEquals(result?.source, "get-on-board");
  assertEquals(result?.sourceId, "semi-senior-backend-golang-23people-remote");
  assertEquals(result?.title, "Semi Senior Developer Back-end Golang");
  assertEquals(result?.company, "23people");
  assertEquals(result?.url, raw.links.public_url);
  assertEquals(result?.description, "Build APIs");
  assertEquals(result?.location, "São Paulo");
  assertEquals(result?.country, "BR");
  assertEquals(result?.remote, true);
  assertEquals(result?.postedAt, "1767225600");
  assertEquals(result?.tags?.includes("Programming"), true);
});

// Objective: items without title/url are rejected.
Deno.test("normalizeGetOnBoardJob returns null without title or url", () => {
  // Arrange & Act & Assert
  assertEquals(
    normalizeGetOnBoardJob({ attributes: { title: "Dev" } }),
    null,
  );
  assertEquals(
    normalizeGetOnBoardJob({ links: { public_url: "https://x.example/j/1" } }),
    null,
  );
  assertEquals(normalizeGetOnBoardJob(null), null);
  assertEquals(normalizeGetOnBoardJob("x"), null);
});
