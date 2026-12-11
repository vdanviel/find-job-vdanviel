import { assertEquals } from "jsr:@std/assert";
import {
  closeDatabase,
  deleteAllPersistedJobs,
  get,
  getAllTableCounts,
  getPersistedJobCounts,
  getProfileCache,
  initDatabase,
  listKnownTelegramChatIds,
  pruneOldSeenJobs,
  recordApplication,
  recordSeenJob,
  recordSentEmail,
  recordTelegramChat,
  run,
  saveProfileCache,
  truncateAllTables,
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

Deno.test("deleteAllPersistedJobs removes all job data and preserves profile and chats", async () => {
  closeDatabase();
  await initDatabase(":memory:");
  try {
    recordSeenJob({
      id: "job-1",
      source: "test",
      title: "Job 1",
      status: "viewed",
    });
    recordApplication({
      id: "app-1",
      jobId: "job-1",
      status: "queued",
    });
    recordSentEmail({
      id: "email-1",
      jobId: "job-1",
      contactEmail: "hr@example.com",
      subject: "Subject",
    });
    saveProfileCache("cv-hash", "{}", "heuristic");
    recordTelegramChat(123, "private");

    assertEquals(getPersistedJobCounts(), {
      seenJobs: 1,
      applications: 1,
      sentEmails: 1,
    });

    assertEquals(deleteAllPersistedJobs(), {
      seenJobs: 1,
      applications: 1,
      sentEmails: 1,
    });
    assertEquals(getPersistedJobCounts(), {
      seenJobs: 0,
      applications: 0,
      sentEmails: 0,
    });
    assertEquals(getProfileCache()?.cv_hash, "cv-hash");
    assertEquals(listKnownTelegramChatIds(), ["123"]);

    assertEquals(deleteAllPersistedJobs(), {
      seenJobs: 0,
      applications: 0,
      sentEmails: 0,
    });
  } finally {
    closeDatabase();
  }
});

Deno.test("truncateAllTables removes every row from every table", async () => {
  // Arrange
  closeDatabase();
  await initDatabase(":memory:");
  try {
    recordSeenJob({
      id: "job-1",
      source: "test",
      title: "Job 1",
      status: "viewed",
    });
    recordApplication({
      id: "app-1",
      jobId: "job-1",
      status: "queued",
    });
    recordSentEmail({
      id: "email-1",
      jobId: "job-1",
      contactEmail: "hr@example.com",
      subject: "Subject",
    });
    saveProfileCache("cv-hash", "{}", "heuristic");
    recordTelegramChat(123, "private");

    // Act
    const removed = truncateAllTables();

    // Assert
    assertEquals(removed, {
      seenJobs: 1,
      applications: 1,
      sentEmails: 1,
      profileCache: 1,
      telegramChats: 1,
    });
    assertEquals(getAllTableCounts(), {
      seenJobs: 0,
      applications: 0,
      sentEmails: 0,
      profileCache: 0,
      telegramChats: 0,
    });
    assertEquals(getProfileCache(), null);
    assertEquals(listKnownTelegramChatIds(), []);
    assertEquals(truncateAllTables(), {
      seenJobs: 0,
      applications: 0,
      sentEmails: 0,
      profileCache: 0,
      telegramChats: 0,
    });
  } finally {
    closeDatabase();
  }
});
