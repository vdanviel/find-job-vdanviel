import { cleanText, uniq } from "../utils/text.ts";

const EMAIL_REGEX = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;
const MAILTO_REGEX = /mailto:([^\s?"'<>]+)(?:\?[^\s"'<>]*)?/gi;

const BLOCKED_LOCAL_PARTS = [
  "noreply",
  "no-reply",
  "no_reply",
  "no-reply",
  "donotreply",
  "do-not-reply",
  "do_not_reply",
  "notifications",
  "notification",
  "notify",
  "mailer-daemon",
  "postmaster",
  "webmaster",
  "support",
  "helpdesk",
  "unsubscribe",
  "newsletter",
  "marketing",
  "abuse",
  "security",
  "privacy",
  "legal",
  "billing",
  "root",
  "admin",
  "system",
  "automated",
  "auto-reply",
  "autoreply",
];

const BLOCKED_DOMAINS = [
  "example.com",
  "example.org",
  "example.net",
  "example.invalid",
  "test.com",
  "test.invalid",
  "localhost",
  "invalid",
  "sentry.io",
  "wixpress.com",
  "wordpress.com",
  "godaddy.com",
  "cloudflare.com",
];

const BLOCKED_LOCAL_EXACT = [
  "test",
  "email",
  "user",
  "name",
  "yourname",
  "you",
  "me",
  "sample",
  "demo",
];
const RECRUITING_LOCAL_PATTERNS = [
  /(^|[._-])rh([._-]|$)/i,
  /(^|[._-])hr([._-]|$)/i,
  /recruit/i,
  /recrut/i,
  /talent/i,
  /talento/i,
  /career/i,
  /careers/i,
  /job/i,
  /jobs/i,
  /vaga/i,
  /vagas/i,
  /hiring/i,
  /hire/i,
  /contrat/i,
  /people/i,
  /human/i,
  /curriculo/i,
  /curriculum/i,
  /(^|[._-])cv([._-]|$)/i,
  /resume/i,
];

export function extractContactEmails(...inputs: unknown[]): string[] {
  const emails: string[] = [];

  for (const input of inputs) {
    if (input === undefined || input === null || input === "") continue;
    const raw = typeof input === "string" ? input : safeJSONStringify(input);
    if (!raw) continue;

    collectEmails(raw, emails);
    collectEmails(deobfuscateEmail(raw), emails);
  }

  return rankContactEmails(uniq(emails.map((email) => email.toLowerCase())));
}

export function extractRecruitingEmails(...inputs: unknown[]): string[] {
  return extractContactEmails(...inputs);
}

export function isValidContactEmail(value: string): boolean {
  const email = value.trim().replace(/[),.;:!?]+$/g, "").toLowerCase();
  const syntacticallyValid = /^[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}$/i.test(
    email,
  );
  return syntacticallyValid && !isBlockedEmail(email);
}

export function pickContactEmail(...inputs: unknown[]): string | undefined {
  return extractContactEmails(...inputs)[0];
}

function collectEmails(raw: string, emails: string[]): void {
  const decoded = decodeBasicEntities(raw);
  for (const match of decoded.matchAll(EMAIL_REGEX)) {
    addEmail(match[0], emails);
  }
  for (const match of decoded.matchAll(MAILTO_REGEX)) {
    try {
      addEmail(decodeURIComponent(match[1]), emails);
    } catch {
      addEmail(match[1], emails);
    }
  }
}

function addEmail(value: string, emails: string[]): void {
  const email = value
    .trim()
    .replace(/^mailto:/i, "")
    .replace(/[),.;:!?]+$/g, "")
    .toLowerCase();
  if (isBlockedEmail(email)) return;
  emails.push(email);
}

function isBlockedEmail(email: string): boolean {
  const match = email.match(/^([^@\s]+)@([^@\s]+)$/);
  if (!match) return true;
  const local = match[1].toLowerCase();
  const domain = match[2].toLowerCase().replace(/\.$/, "");
  const tld = domain.split(".").pop() ?? "";
  if (BLOCKED_LOCAL_EXACT.includes(local)) return true;
  if (
    BLOCKED_LOCAL_PARTS.some((blocked) =>
      local === blocked || local.includes(blocked)
    )
  ) return true;
  if (
    local.startsWith("no-reply") || local.startsWith("noreply") ||
    local.startsWith("no_reply")
  ) return true;
  if (
    local.includes("noreply") || local.includes("no-reply") ||
    local.includes("no_reply")
  ) return true;
  if (local.endsWith("-noreply") || local.endsWith("-no-reply")) return true;
  if (
    BLOCKED_DOMAINS.some((blocked) =>
      domain === blocked || domain.endsWith(`.${blocked}`)
    )
  ) return true;
  if (["png", "jpg", "jpeg", "gif", "webp", "svg", "css", "js"].includes(tld)) {
    return true;
  }
  if (domain.includes("..")) return true;
  return false;
}

function rankContactEmails(emails: string[]): string[] {
  return emails.sort((a, b) =>
    recruitingScore(b) - recruitingScore(a) || a.localeCompare(b)
  );
}

function recruitingScore(email: string): number {
  const local = email.split("@")[0] ?? "";
  let score = 0;
  for (const pattern of RECRUITING_LOCAL_PATTERNS) {
    if (pattern.test(local)) score += 2;
  }
  if (/(rh|hr|recruit|recrut|talent|job|vaga|career|hiring)/i.test(local)) {
    score += 3;
  }
  if (local === "contact" || local === "info" || local === "hello") score += 1;
  return score;
}

function deobfuscateEmail(value: string): string {
  return value
    .replace(/\[(?:at|@)\]|\((?:at|@)\)|\{(?:at|@)\}/gi, "@")
    .replace(/\[(?:dot|\.)\]|\((?:dot|\.)\)|\{(?:dot|\.)\}/gi, ".")
    .replace(/\s+\[at\]\s+/gi, "@")
    .replace(/\s+\(at\)\s+/gi, "@")
    .replace(/\s+\[dot\]\s+/gi, ".")
    .replace(/\s+\(dot\)\s+/gi, ".");
}

function decodeBasicEntities(value: string): string {
  return value
    .replace(/&amp;/gi, "&")
    .replace(/&#64;/g, "@")
    .replace(/&#46;/g, ".")
    .replace(/&commat;/gi, "@")
    .replace(/&period;/gi, ".");
}

function safeJSONStringify(value: unknown): string {
  try {
    return JSON.stringify(value) ?? cleanText(value);
  } catch {
    return cleanText(value);
  }
}
