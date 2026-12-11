import { assertEquals, assertStringIncludes } from "jsr:@std/assert";
import { buildDeleteReply, deleteAllData } from "../../src/bot/telegram.ts";
import {
  closeDatabase,
  getAllTableCounts,
  initDatabase,
  recordApplication,
  recordSeenJob,
  recordSentEmail,
  recordTelegramChat,
  saveProfileCache,
} from "../../src/db/database.ts";

async function seedAllTables(): Promise<void> {
  closeDatabase();
  await initDatabase(":memory:");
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
}

Deno.test("deleteAllData purges the queue and truncates all tables", async () => {
  // Arrange
  await seedAllTables();
  let purged = false;
  try {
    // Act
    const result = await deleteAllData(async () => {
      purged = true;
    });

    // Assert
    assertEquals(purged, true);
    assertEquals(result.queuePurged, true);
    assertEquals(result.errors, []);
    assertEquals(result.removed, {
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
    assertStringIncludes(buildDeleteReply(result), "Exclusão concluída");
    assertStringIncludes(buildDeleteReply(result), "esvaziada");
  } finally {
    closeDatabase();
  }
});

Deno.test("deleteAllData still truncates when the purge fails", async () => {
  // Arrange
  await seedAllTables();
  try {
    // Act
    const result = await deleteAllData(async () => {
      throw new Error("PurgeQueueInProgress");
    });

    // Assert
    assertEquals(result.queuePurged, false);
    assertEquals(result.errors, ["fila SQS: PurgeQueueInProgress"]);
    assertEquals(result.removed?.seenJobs, 1);
    assertEquals(getAllTableCounts().seenJobs, 0);
    const reply = buildDeleteReply(result);
    assertStringIncludes(reply, "Exclusão parcial");
    assertStringIncludes(reply, "NÃO esvaziada");
  } finally {
    closeDatabase();
  }
});

Deno.test("deleteAllData reports a missing purge callback but still truncates", async () => {
  // Arrange
  await seedAllTables();
  try {
    // Act
    const result = await deleteAllData(undefined);

    // Assert
    assertEquals(result.queuePurged, false);
    assertEquals(result.errors.length, 1);
    assertStringIncludes(result.errors[0], "não configurada");
    assertEquals(getAllTableCounts().telegramChats, 0);
  } finally {
    closeDatabase();
  }
});
