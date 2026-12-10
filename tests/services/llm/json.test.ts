import { assertEquals, assertThrows } from "jsr:@std/assert";
import { extractJSON } from "../../../src/services/llm/json.ts";

Deno.test("extracts JSON object from prose and code fences", () => {
  assertEquals(extractJSON('```json\n{"ok":true,"n":2}\n```'), {
    ok: true,
    n: 2,
  });
  assertEquals(extractJSON('Result:\n{"ok":true}\nthanks'), { ok: true });
});

Deno.test("extracts nested JSON arrays", () => {
  assertEquals(extractJSON('prefix [{"a":1},{"a":2}] suffix'), [{ a: 1 }, {
    a: 2,
  }]);
});

Deno.test("repairs JSON truncated mid-string at the token limit", () => {
  // Arrange: production shape — Bedrock stopped mid-reason inside matchReasons.
  const truncated = "```json\n{\n" +
    '  "matchScore": 5,\n' +
    '  "shouldApply": false,\n' +
    '  "matchReasons": [\n' +
    '    "Candidate is a software developer focused on back-end development",\n' +
    '    "Experience is in technical roles, not People Operations",\n' +
    "    \"Candidate's professional summary does not demonstrate th";

  // Act / Assert
  assertEquals(extractJSON(truncated), {
    matchScore: 5,
    shouldApply: false,
    matchReasons: [
      "Candidate is a software developer focused on back-end development",
      "Experience is in technical roles, not People Operations",
      "Candidate's professional summary does not demonstrate th",
    ],
  });
});

Deno.test("repairs JSON truncated after a comma or before closing brackets", () => {
  assertEquals(extractJSON('{"ok":true,"items":[1,2,'), {
    ok: true,
    items: [1, 2],
  });
  assertEquals(extractJSON('{"ok":true,"items":[1,2'), {
    ok: true,
    items: [1, 2],
  });
  assertEquals(extractJSON('{"msg":"abc\\'), { msg: "abc" });
});

Deno.test("drops the dangling field when JSON is truncated after a colon", () => {
  assertEquals(extractJSON('{"ok":true,"bad":'), { ok: true });
});

Deno.test("still throws when no JSON can be salvaged", () => {
  assertThrows(
    () => extractJSON("not json"),
    Error,
    "Model did not return valid JSON",
  );
  assertThrows(
    () => extractJSON('{"a":}'),
    Error,
    "Model did not return valid JSON",
  );
  assertThrows(
    () => extractJSON("{"),
    Error,
    "Model did not return valid JSON",
  );
});
