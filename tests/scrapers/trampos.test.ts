import { assertEquals } from "jsr:@std/assert";
import { normalizeTramposJob } from "../../src/scrapers/trampos.ts";

// Objective: a wrapped feed item maps to a RawJobInput with an ISO date.
Deno.test("normalizeTramposJob maps a wrapped feed payload", () => {
  // Arrange
  const raw = {
    opportunity: {
      id: 775344,
      name: "Customer Success ",
      published_at: "2026-12-10 16:54:12 -0300",
      company_name: "Agência Canna",
      permalink: "https://trampos.co/oportunidades/775344-customer-success",
    },
  };

  // Act
  const result = normalizeTramposJob(raw);

  // Assert
  assertEquals(result?.source, "trampos");
  assertEquals(result?.sourceId, "775344");
  assertEquals(result?.title, "Customer Success");
  assertEquals(result?.company, "Agência Canna");
  assertEquals(result?.url, raw.opportunity.permalink);
  assertEquals(result?.description, "");
  assertEquals(result?.postedAt, "2026-12-10T16:54:12-03:00");
});

// Objective: also accepts the flat item shape.
Deno.test("normalizeTramposJob maps a flat payload", () => {
  // Arrange & Act
  const result = normalizeTramposJob({
    id: 1,
    name: "Dev",
    company_name: "Acme",
    permalink: "https://trampos.co/oportunidades/1-dev",
  });

  // Assert
  assertEquals(result?.title, "Dev");
  assertEquals(result?.postedAt, undefined);
});

// Objective: items without title/url are rejected.
Deno.test("normalizeTramposJob returns null without title or url", () => {
  // Arrange & Act & Assert
  assertEquals(
    normalizeTramposJob({ permalink: "https://x.example/o/1" }),
    null,
  );
  assertEquals(normalizeTramposJob({ name: "Dev" }), null);
  assertEquals(normalizeTramposJob(null), null);
  assertEquals(normalizeTramposJob("x"), null);
});
