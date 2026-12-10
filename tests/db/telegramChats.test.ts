import { assertEquals } from "jsr:@std/assert";
import {
  closeDatabase,
  initDatabase,
  listKnownTelegramChatIds,
  recordTelegramChat,
} from "../../src/db/database.ts";

Deno.test("records known Telegram chat ids once", async () => {
  closeDatabase();
  await initDatabase(":memory:");
  try {
    recordTelegramChat(123, "private");
    recordTelegramChat("123", "private");
    recordTelegramChat(-456, "group");
    recordTelegramChat("456", "private");
    recordTelegramChat("");

    const actual = listKnownTelegramChatIds().sort();
    const expected = ["123", "-456", "456"].sort();
    assertEquals(actual, expected);
  } finally {
    closeDatabase();
  }
});
