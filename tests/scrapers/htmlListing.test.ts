import { assertEquals } from "jsr:@std/assert";
import { isListingUrl } from "../../src/scrapers/htmlListing.ts";

// Objective: the listing/search page itself is recognised (ignoring query
// string and trailing slash) so it is never mistaken for a specific posting.
Deno.test("isListingUrl matches the listing page regardless of query string", () => {
  const listings = ["https://example.com/vagas?search=javascript"];

  assertEquals(isListingUrl("https://example.com/vagas", listings), true);
  assertEquals(
    isListingUrl("https://example.com/vagas/?search=python", listings),
    true,
  );
  assertEquals(
    isListingUrl("https://example.com/vagas/backend-123", listings),
    false,
  );
  assertEquals(
    isListingUrl("https://other.example.com/vagas", listings),
    false,
  );
});
