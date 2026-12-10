import { assertEquals } from "jsr:@std/assert";
import { makeJobs } from "../../src/scrapers/job.ts";
import type { RawJobInput } from "../../src/scrapers/types.ts";

Deno.test("makeJobs returns all valid jobs", async () => {
  // Arrange
  const inputs: RawJobInput[] = [
    {
      source: "test",
      title: "Engineer",
      url: "https://company.com/jobs/1",
      description: "TypeScript role",
    },
    {
      source: "test",
      title: "Designer",
      url: "https://company.com/jobs/2",
      description: "Product design role",
    },
  ];

  // Act
  const jobs = await makeJobs(inputs);

  // Assert
  assertEquals(jobs.length, 2);
  assertEquals(jobs.map((job) => job.title), ["Engineer", "Designer"]);
});

Deno.test("makeJobs skips a job whose makeJob fails and keeps the others", async () => {
  // Arrange
  const inputs: RawJobInput[] = [
    {
      source: "test",
      title: "Engineer",
      url: "https://company.com/jobs/1",
      description: "TypeScript role",
    },
    {
      source: "test",
      title: {
        toString() {
          throw new Error("title boom");
        },
      } as unknown as string,
      url: "https://company.com/jobs/2",
    },
  ];

  // Act
  const jobs = await makeJobs(inputs);

  // Assert
  assertEquals(jobs.length, 1);
  assertEquals(jobs[0].title, "Engineer");
});
