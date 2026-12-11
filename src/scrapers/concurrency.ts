import { getInteger } from "../config/env.ts";

/** Max simultaneous board/company requests per ATS scraper (env-tunable). */
export function scraperConcurrency(): number {
  return Math.max(1, Math.min(16, getInteger("SCRAPER_CONCURRENCY", 4)));
}

/**
 * Runs `fn` over items with at most `concurrency` in flight, preserving input
 * order and `Promise.allSettled` semantics (never rejects as a whole).
 */
export async function mapWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  fn: (item: T, index: number) => Promise<R>,
): Promise<PromiseSettledResult<R>[]> {
  const results: PromiseSettledResult<R>[] = new Array(items.length);
  if (!items.length) return results;
  const limit = Math.max(1, Math.min(concurrency, items.length));
  let next = 0;

  async function worker(): Promise<void> {
    while (next < items.length) {
      const index = next++;
      try {
        results[index] = {
          status: "fulfilled",
          value: await fn(items[index], index),
        };
      } catch (reason) {
        results[index] = { status: "rejected", reason };
      }
    }
  }

  await Promise.all(Array.from({ length: limit }, () => worker()));
  return results;
}
