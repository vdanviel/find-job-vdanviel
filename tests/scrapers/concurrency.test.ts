import { assertEquals } from "jsr:@std/assert";
import { mapWithConcurrency } from "../../src/scrapers/concurrency.ts";

// Objective: input order is preserved while at most N run at once.
Deno.test("mapWithConcurrency preserves order and caps parallelism", async () => {
  // Arrange
  let active = 0;
  let maxActive = 0;

  // Act
  const results = await mapWithConcurrency(
    [1, 2, 3, 4, 5, 6, 7, 8, 9],
    3,
    async (item) => {
      active++;
      maxActive = Math.max(maxActive, active);
      await new Promise((resolve) => setTimeout(resolve, 5));
      active--;
      if (item === 5) throw new Error("boom");
      return item * 2;
    },
  );

  // Assert
  assertEquals(maxActive <= 3, true);
  assertEquals(results.length, 9);
  assertEquals(
    results.map((r) => r.status === "fulfilled" ? r.value : "rejected"),
    [2, 4, 6, 8, "rejected", 12, 14, 16, 18],
  );
});

// Objective: an empty input resolves to an empty result list.
Deno.test("mapWithConcurrency handles empty input", async () => {
  // Arrange & Act & Assert
  assertEquals(
    await mapWithConcurrency<number, number>([], 4, async (n) => n),
    [],
  );
});
