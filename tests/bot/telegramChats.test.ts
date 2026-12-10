import { assertEquals } from "jsr:@std/assert";
import { knownTelegramChatRecipients } from "../../src/bot/telegram.ts";
import {
  closeDatabase,
  initDatabase,
  recordTelegramChat,
} from "../../src/db/database.ts";

Deno.test("daily routine recipients include known chats, ALLOWED_CHAT_ID, and no duplicates", async () => {
  closeDatabase();
  await initDatabase(":memory:");
  const previousAllowedChatId = Deno.env.get("ALLOWED_CHAT_ID");
  try {
    recordTelegramChat(123, "private");
    recordTelegramChat(-456, "group");
    Deno.env.set("ALLOWED_CHAT_ID", "456");

    const recipients = knownTelegramChatRecipients();
    assertEquals(recipients.length, 3);
    assertEquals(new Set(recipients), new Set([123, -456, 456]));
  } finally {
    if (previousAllowedChatId === undefined) {
      Deno.env.delete("ALLOWED_CHAT_ID");
    } else {
      Deno.env.set("ALLOWED_CHAT_ID", previousAllowedChatId);
    }
    closeDatabase();
  }
});
