import { assertEquals } from "jsr:@std/assert";
import { OllamaProvider } from "../../../src/services/llm/providers/OllamaProvider.ts";
import { OpenRouterProvider } from "../../../src/services/llm/providers/OpenRouterProvider.ts";

function stubFetch(
  respond: (call: number) => Record<string, unknown>,
): { bodies: Record<string, unknown>[]; restore: () => void } {
  const originalFetch = globalThis.fetch;
  const bodies: Record<string, unknown>[] = [];
  let call = 0;
  globalThis.fetch = ((_input: RequestInfo | URL, init?: RequestInit) => {
    call++;
    bodies.push(
      JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>,
    );
    return Promise.resolve(
      new Response(JSON.stringify(respond(call)), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );
  }) as typeof fetch;
  return {
    bodies,
    restore: () => {
      globalThis.fetch = originalFetch;
    },
  };
}

Deno.test("OpenRouter structured sends default max_tokens and bumps it on retry", async () => {
  // Arrange: first response is unusable JSON, the correction retry succeeds.
  const { bodies, restore } = stubFetch((call) => ({
    choices: [{
      message: { content: call === 1 ? "not json" : '{"ok":true}' },
      finish_reason: "stop",
    }],
  }));
  const provider = new OpenRouterProvider("test-key", "test-model");

  // Act
  let result: { ok: boolean } | undefined;
  try {
    result = await provider.generateStructuredJSON<{ ok: boolean }>(
      [{ role: "user", content: "hi" }],
      { type: "object" },
      { temperature: 0 },
    );
  } finally {
    restore();
  }

  // Assert
  assertEquals(result, { ok: true });
  assertEquals(bodies[0]?.max_tokens, 4_000);
  assertEquals(bodies[1]?.max_tokens, 8_000);
});

Deno.test("Ollama structured sends default num_predict and bumps it on retry", async () => {
  // Arrange: first response is unusable JSON, the correction retry succeeds.
  const { bodies, restore } = stubFetch((call) => ({
    message: { content: call === 1 ? "not json" : '{"ok":true}' },
    done: true,
    done_reason: "stop",
  }));
  const provider = new OllamaProvider("http://localhost:11434", "test-model");

  // Act
  let result: { ok: boolean } | undefined;
  try {
    result = await provider.generateStructuredJSON<{ ok: boolean }>(
      [{ role: "user", content: "hi" }],
      { type: "object" },
      { temperature: 0 },
    );
  } finally {
    restore();
  }

  // Assert
  assertEquals(result, { ok: true });
  const firstOptions = bodies[0]?.options as
    | Record<string, unknown>
    | undefined;
  const retryOptions = bodies[1]?.options as
    | Record<string, unknown>
    | undefined;
  assertEquals(firstOptions?.num_predict, 4_000);
  assertEquals(retryOptions?.num_predict, 8_000);
});
