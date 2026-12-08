import { assertEquals } from "jsr:@std/assert";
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
