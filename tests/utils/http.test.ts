import { assertEquals, assertRejects } from "jsr:@std/assert";
import {
  fetchJson,
  fetchText,
  parseRetryAfterMs,
} from "../../src/utils/http.ts";

function stubFetch(makeResponse: (call: number) => Response) {
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = (() => {
    const response = makeResponse(calls);
    calls++;
    return Promise.resolve(response);
  }) as typeof fetch;
  return {
    calls: () => calls,
    restore: () => {
      globalThis.fetch = originalFetch;
    },
  };
}

function rateLimitedResponse(): Response {
  return new Response("slow down", {
    status: 429,
    headers: { "Retry-After": "0" },
  });
}

Deno.test("fetchText retries once on HTTP 429 and returns the body", async () => {
  // Arrange
  const stub = stubFetch((call) =>
    call === 0 ? rateLimitedResponse() : new Response("ok", { status: 200 })
  );

  // Act
  let result = "";
  try {
    result = await fetchText("https://example.com/jobs");
  } finally {
    stub.restore();
  }

  // Assert
  assertEquals(result, "ok");
  assertEquals(stub.calls(), 2);
});

Deno.test("fetchJson retries once on HTTP 429 and returns parsed JSON", async () => {
  // Arrange
  const stub = stubFetch((call) =>
    call === 0
      ? rateLimitedResponse()
      : new Response(JSON.stringify({ ok: true }), { status: 200 })
  );

  // Act
  let result: { ok?: boolean } = {};
  try {
    result = await fetchJson<{ ok?: boolean }>("https://example.com/jobs");
  } finally {
    stub.restore();
  }

  // Assert
  assertEquals(result, { ok: true });
  assertEquals(stub.calls(), 2);
});

Deno.test("fetchText throws HTTP 429 after exhausting retries", async () => {
  // Arrange
  const stub = stubFetch(() => rateLimitedResponse());

  // Act & Assert
  try {
    await assertRejects(
      () => fetchText("https://example.com/jobs"),
      Error,
      "HTTP 429",
    );
  } finally {
    stub.restore();
  }
  assertEquals(stub.calls(), 3);
});

Deno.test("fetchText does not retry on HTTP 404", async () => {
  // Arrange
  const stub = stubFetch(() => new Response("missing", { status: 404 }));

  // Act & Assert
  try {
    await assertRejects(
      () => fetchText("https://example.com/jobs"),
      Error,
      "HTTP 404",
    );
  } finally {
    stub.restore();
  }
  assertEquals(stub.calls(), 1);
});

Deno.test("parseRetryAfterMs parses delta-seconds and caps the delay", () => {
  assertEquals(parseRetryAfterMs("2"), 2_000);
  assertEquals(parseRetryAfterMs("60"), 10_000);
  assertEquals(parseRetryAfterMs("0"), 0);
});

Deno.test("parseRetryAfterMs parses HTTP-date relative to now", () => {
  const nowMs = Date.parse("Wed, 21 Oct 2015 07:28:00 GMT");
  assertEquals(
    parseRetryAfterMs(new Date(nowMs + 5_000).toUTCString(), nowMs),
    5_000,
  );
  assertEquals(
    parseRetryAfterMs(new Date(nowMs - 5_000).toUTCString(), nowMs),
    0,
  );
});

Deno.test("parseRetryAfterMs returns undefined for missing or invalid values", () => {
  assertEquals(parseRetryAfterMs(null), undefined);
  assertEquals(parseRetryAfterMs(""), undefined);
  assertEquals(parseRetryAfterMs("not a date"), undefined);
});
