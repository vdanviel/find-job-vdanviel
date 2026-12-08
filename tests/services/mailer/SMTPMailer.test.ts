import { assertEquals } from "jsr:@std/assert";
import { getSMTPTransportOptions } from "../../../src/services/mailer/SMTPMailer.ts";

const keys = [
  "SMTP_HOST",
  "SMTP_PORT",
  "SMTP_SECURE",
  "SMTP_REQUIRE_TLS",
  "SMTP_AUTH",
  "SMTP_USER",
  "SMTP_PASS",
];

function resetSMTPEnv(): void {
  for (const key of keys) Deno.env.delete(key);
}

Deno.test("SMTP transport uses arbitrary ports and auto TLS defaults", () => {
  resetSMTPEnv();
  Deno.env.set("SMTP_HOST", "smtp.example.com");
  Deno.env.set("SMTP_PORT", "2525");
  const options = getSMTPTransportOptions();
  assertEquals(options.host, "smtp.example.com");
  assertEquals(options.port, 2525);
  assertEquals(options.secure, false);
  assertEquals(options.requireTLS, false);
});

Deno.test("SMTP transport auto TLS for 465 and STARTTLS for 587", () => {
  resetSMTPEnv();
  Deno.env.set("SMTP_HOST", "smtp.example.com");

  Deno.env.set("SMTP_PORT", "465");
  let options = getSMTPTransportOptions();
  assertEquals(options.secure, true);
  assertEquals(options.requireTLS, false);

  Deno.env.set("SMTP_PORT", "587");
  options = getSMTPTransportOptions();
  assertEquals(options.secure, false);
  assertEquals(options.requireTLS, true);
});

Deno.test("SMTP transport honors explicit TLS overrides", () => {
  resetSMTPEnv();
  Deno.env.set("SMTP_PORT", "587");
  Deno.env.set("SMTP_SECURE", "true");
  Deno.env.set("SMTP_REQUIRE_TLS", "false");
  const options = getSMTPTransportOptions();
  assertEquals(options.secure, true);
  assertEquals(options.requireTLS, false);
});

Deno.test("SMTP auth is optional and From addressing is independent", () => {
  resetSMTPEnv();
  Deno.env.set("SMTP_AUTH", "false");
  const options = getSMTPTransportOptions();
  assertEquals(options.auth, undefined);
});

Deno.test("Gmail App Password spaces are stripped only for smtp.gmail.com", () => {
  resetSMTPEnv();
  Deno.env.set("SMTP_HOST", "smtp.gmail.com");
  Deno.env.set("SMTP_AUTH", "true");
  Deno.env.set("SMTP_USER", "user@gmail.com");
  Deno.env.set("SMTP_PASS", "xxxx xxxx xxxx xxxx");
  const gmail = getSMTPTransportOptions();
  assertEquals(gmail.auth?.pass, "xxxxxxxxxxxxxxxx");

  Deno.env.set("SMTP_HOST", "smtp.example.com");
  const generic = getSMTPTransportOptions();
  assertEquals(generic.auth?.pass, "xxxx xxxx xxxx xxxx");
});

Deno.test("SMTP pooling remains conservative", () => {
  resetSMTPEnv();
  const options = getSMTPTransportOptions();
  assertEquals(options.pool, true);
  assertEquals(options.maxConnections, 1);
  assertEquals(options.maxMessages, 20);
});
