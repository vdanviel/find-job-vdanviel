import { assertEquals } from "jsr:@std/assert";
import { normalizeHimalayasJob } from "../../src/scrapers/himalayas.ts";

// Objective: a complete Himalayas job maps to a RawJobInput.
Deno.test("normalizeHimalayasJob maps a full listing payload", () => {
  // Arrange
  const guid =
    "https://himalayas.app/companies/ithr-technologies-consulting-llc/jobs/senior-python-developer-9627617409";
  const raw = {
    title: "Senior Python Developer",
    guid,
    companyName: "ITHR Technologies Consulting LLC",
    companySlug: "ithr-technologies-consulting-llc",
    employmentType: "Full Time",
    seniority: ["Senior"],
    locationRestrictions: ["Worldwide"],
    categories: ["Engineering"],
    description: "<p>Python role</p>",
    applicationLink: `${guid}/apply`,
    pubDate: 1767225600,
  };

  // Act
  const result = normalizeHimalayasJob(raw);

  // Assert
  assertEquals(result?.source, "himalayas");
  assertEquals(result?.sourceId, guid);
  assertEquals(result?.title, "Senior Python Developer");
  assertEquals(result?.company, "ITHR Technologies Consulting LLC");
  assertEquals(result?.url, guid);
  assertEquals(result?.applyUrl, `${guid}/apply`);
  assertEquals(result?.description, "Python role");
  assertEquals(result?.location, "Worldwide");
  assertEquals(result?.remote, true);
  assertEquals(result?.seniority, "Senior");
  assertEquals(result?.postedAt, "1767225600");
  assertEquals(result?.tags?.includes("Full Time"), true);
});

// Objective: jobs without title/url are rejected.
Deno.test("normalizeHimalayasJob returns null without title or url", () => {
  // Arrange & Act & Assert
  assertEquals(
    normalizeHimalayasJob({ guid: "https://x.example/j/1" }),
    null,
  );
  assertEquals(normalizeHimalayasJob({ title: "Engineer" }), null);
  assertEquals(normalizeHimalayasJob(null), null);
  assertEquals(normalizeHimalayasJob("x"), null);
});
