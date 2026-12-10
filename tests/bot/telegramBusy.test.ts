import { assert, assertEquals, assertStringIncludes } from "jsr:@std/assert";
import {
  SCRAPING_BUSY_MESSAGE,
  shouldBlockWhileScraping,
} from "../../src/bot/telegram.ts";

// Objective: while scraping runs, a normal text message is blocked so the
// bot can answer with the standard busy message instead of starting a new run.
Deno.test("busy blocks a text message without a pending edit", () => {
  // Arrange
  const input = { busy: true, hasPendingEdit: false, isTextMessage: true };

  // Act
  const blocked = shouldBlockWhileScraping(input);

  // Assert
  assertEquals(blocked, true);
});

// Objective: with nothing running, text messages flow to the handlers.
Deno.test("idle does not block a text message", () => {
  // Arrange
  const input = { busy: false, hasPendingEdit: false, isTextMessage: true };

  // Act
  const blocked = shouldBlockWhileScraping(input);

  // Assert
  assertEquals(blocked, false);
});

// Objective: the text replacing a pending approval e-mail must keep working
// while a run is in progress, or the approval flow would deadlock.
Deno.test("busy does not block an approval-edit text", () => {
  // Arrange
  const input = { busy: true, hasPendingEdit: true, isTextMessage: true };

  // Act
  const blocked = shouldBlockWhileScraping(input);

  // Assert
  assertEquals(blocked, false);
});

// Objective: callback queries (approval buttons, cached pagination) are not
// text messages and must never be answered with the busy message.
Deno.test("busy does not block a non-text update", () => {
  // Arrange
  const input = { busy: true, hasPendingEdit: false, isTextMessage: false };

  // Act
  const blocked = shouldBlockWhileScraping(input);

  // Assert
  assertEquals(blocked, false);
});

// Objective: the standard message tells the user the agent only replies
// again after the scraping process finishes.
Deno.test("busy message explains the agent replies after scraping", () => {
  // Arrange / Act / Assert
  assert(
    SCRAPING_BUSY_MESSAGE.length > 0,
    "busy message must not be empty",
  );
  assertStringIncludes(SCRAPING_BUSY_MESSAGE, "scraping em andamento");
  assertStringIncludes(SCRAPING_BUSY_MESSAGE, "Aguarde a conclusão");
});
