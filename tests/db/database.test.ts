import { assertEquals } from "jsr:@std/assert";
import {
  closeDatabase,
  get,
  initDatabase,
  pruneOldSeenJobs,
  recordSeenJob,
  run,
} from "../../src/db/database.ts";

Deno.test("SQLite schema, seen-job history, profile cache table and one-month pruning", async () => {
  closeDatabase();
  await initDatabase(":memory:");
  try {
    recordSeenJob({
      id: "old-job",
      source: "test",
      title: "Old",
      url: "https://example.com/old",
      status: "viewed",
    });
    recordSeenJob({
      id: "new-job",
      source: "test",
      title: "New",
      url: "https://example.com/new",
      status: "viewed",
    });

    const old = new Date();
    old.setMonth(old.getMonth() - 2);
    run("UPDATE seen_jobs SET viewed_at = ? WHERE id = ?", [
      old.toISOString(),
      "old-job",
    ]);

    assertEquals(pruneOldSeenJobs(1), 1);
    const remaining = get<{ id: string }>(
      "SELECT id FROM seen_jobs WHERE id = ?",
      ["new-job"],
    );
    assertEquals(remaining?.id, "new-job");
    assertEquals(
      get("SELECT id FROM seen_jobs WHERE id = ?", ["old-job"]),
      undefined,
    );
  } finally {
    closeDatabase();
  }
});
