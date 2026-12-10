import { assertEquals } from "jsr:@std/assert";
import { knownTelegramChatRecipients } from "../../src/bot/telegram.ts";
import {
  closeDatabase,
  initDatabase,
  recordTelegramChat,
} from "../../src/db/database.ts";

Deno.test("known Telegram chat recipients are the registered chats without duplicates", async () => {
  closeDatabase();
  await initDatabase(":memory:");
  try {
    recordTelegramChat(123, "private");
    recordTelegramChat(-456, "group");
    recordTelegramChat(123, "private");

    const recipients = knownTelegramChatRecipients();
    assertEquals(recipients.length, 2);
    assertEquals(new Set(recipients), new Set([123, -456]));
  } finally {
    closeDatabase();
  }
});

Deno.test("known Telegram chat recipients is empty when no chat was registered", async () => {
  closeDatabase();
  await initDatabase(":memory:");
  try {
    assertEquals(knownTelegramChatRecipients(), []);
  } finally {
    closeDatabase();
  }
});
