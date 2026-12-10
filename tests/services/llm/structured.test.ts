import { assertEquals } from "jsr:@std/assert";
import type {
  ChatMessage,
  LLMRequestOptions,
} from "../../../src/services/llm/LLMProvider.ts";
import { generateStructuredJSONViaChat } from "../../../src/services/llm/structured.ts";

const messages: ChatMessage[] = [{ role: "user", content: "hi" }];
const schema = { type: "object" };

Deno.test("structured defaults maxTokens and bumps it on correction retry", async () => {
  // Arrange
  const seen: LLMRequestOptions[] = [];
  const outputs = ["not json", '{"ok":true}'];

  // Act
  const result = await generateStructuredJSONViaChat<{ ok: boolean }>(
    messages,
    schema,
    (_messages, options) => {
      seen.push({ ...options });
      return Promise.resolve(outputs.shift() ?? "{}");
    },
  );

  // Assert
  assertEquals(result, { ok: true });
  assertEquals(seen.length, 2);
  assertEquals(seen[0].maxTokens, 4_000);
  assertEquals(seen[1].maxTokens, 8_000);
});

Deno.test("structured preserves caller options and caps the retry bump", async () => {
  // Arrange
  const seen: LLMRequestOptions[] = [];
  const outputs = ["not json", '{"ok":true}'];

  // Act
  const result = await generateStructuredJSONViaChat<{ ok: boolean }>(
    messages,
    schema,
    (_messages, options) => {
      seen.push({ ...options });
      return Promise.resolve(outputs.shift() ?? "{}");
    },
    { temperature: 0, maxTokens: 6_000 },
  );

  // Assert
  assertEquals(result, { ok: true });
  assertEquals(seen[0], { temperature: 0, maxTokens: 6_000 });
  assertEquals(seen[1], { temperature: 0, maxTokens: 8_192 });
});

Deno.test("structured salvages truncated JSON without a retry", async () => {
  // Arrange
  const seen: LLMRequestOptions[] = [];
  const truncated = '{"matchScore":5,"matchReasons":["does not demonstrate th';

  // Act
  const result = await generateStructuredJSONViaChat<{
    matchScore: number;
    matchReasons: string[];
  }>(
    messages,
    schema,
    (_messages, options) => {
      seen.push({ ...options });
      return Promise.resolve(truncated);
    },
  );

  // Assert
  assertEquals(result, {
    matchScore: 5,
    matchReasons: ["does not demonstrate th"],
  });
  assertEquals(seen.length, 1);
});
