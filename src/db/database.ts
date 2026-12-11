import { DatabaseSync } from "node:sqlite";
import { env } from "../config/env.ts";
import type { JobPosting } from "../scrapers/types.ts";

let db: DatabaseSync | null = null;

export interface ProfileCacheRow {
  cv_hash: string;
  profile_json: string;
  provider?: string;
  updated_at: string;
}

export interface SeenJobInput {
  id: string;
  source: string;
  sourceId?: string;
  title: string;
  company?: string;
  url?: string;
  contactEmail?: string;
  matchScore?: number;
  status?: string;
  payload?: unknown;
}

export interface SentEmailInput {
  id: string;
  jobId: string;
  contactEmail: string;
  subject: string;
  coverLetter?: string;
  gmailMessageId?: string;
  sentAt?: string;
}

export interface PersistedJobCounts {
  seenJobs: number;
  applications: number;
  sentEmails: number;
}

export interface AllTableCounts extends PersistedJobCounts {
  profileCache: number;
  telegramChats: number;
}

const schema = `
CREATE TABLE IF NOT EXISTS seen_jobs (
  id TEXT PRIMARY KEY,
  source TEXT NOT NULL,
  source_id TEXT,
  title TEXT NOT NULL,
  company TEXT,
  url TEXT,
  contact_email TEXT,
  match_score REAL,
  status TEXT NOT NULL DEFAULT 'viewed',
  payload_json TEXT,
  first_seen_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  viewed_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_seen_jobs_viewed_at ON seen_jobs(viewed_at);
CREATE INDEX IF NOT EXISTS idx_seen_jobs_source ON seen_jobs(source);
CREATE INDEX IF NOT EXISTS idx_seen_jobs_status ON seen_jobs(status);
CREATE INDEX IF NOT EXISTS idx_seen_jobs_contact_email ON seen_jobs(contact_email);

CREATE TABLE IF NOT EXISTS profile_cache (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  cv_hash TEXT NOT NULL,
  profile_json TEXT NOT NULL,
  provider TEXT,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sent_emails (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL,
  contact_email TEXT NOT NULL,
  subject TEXT NOT NULL,
  cover_letter TEXT,
  gmail_message_id TEXT,
  sent_at TEXT NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_sent_emails_job_contact
  ON sent_emails(job_id, contact_email);
CREATE INDEX IF NOT EXISTS idx_sent_emails_sent_at ON sent_emails(sent_at);
CREATE INDEX IF NOT EXISTS idx_sent_emails_contact ON sent_emails(contact_email);

CREATE TABLE IF NOT EXISTS applications (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL,
  status TEXT NOT NULL,
  contact_email TEXT,
  payload_json TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_applications_job ON applications(job_id);
CREATE INDEX IF NOT EXISTS idx_applications_status ON applications(status);

CREATE TABLE IF NOT EXISTS telegram_chats (
  chat_id TEXT PRIMARY KEY,
  chat_type TEXT,
  first_seen_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL
);
`;

export async function initDatabase(
  dbPath = env.DB_PATH,
): Promise<DatabaseSync> {
  if (db) return db;

  if (dbPath !== ":memory:") {
    const dir = dbPath.slice(0, Math.max(0, dbPath.lastIndexOf("/")));
    if (dir) await Deno.mkdir(dir, { recursive: true });
  }

  db = new DatabaseSync(dbPath);
  db.exec(
    "PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;",
  );
  db.exec(schema);
  return db;
}

export function getDb(): DatabaseSync {
  if (!db) {
    throw new Error("Database not initialized. Call initDatabase() first.");
  }
  return db;
}

export function closeDatabase(): void {
  db?.close();
  db = null;
}

export function run(
  sql: string,
  params: unknown[] = [],
): { changes: number; lastInsertRowid: number | bigint } {
  const result = getDb().prepare(sql).run(
    ...params as Parameters<ReturnType<DatabaseSync["prepare"]>["run"]>,
  );
  return {
    changes: Number(result.changes ?? 0),
    lastInsertRowid: result.lastInsertRowid ?? 0,
  };
}

export function get<T = Record<string, unknown>>(
  sql: string,
  params: unknown[] = [],
): T | undefined {
  return getDb().prepare(sql).get(
    ...params as Parameters<ReturnType<DatabaseSync["prepare"]>["get"]>,
  ) as
    | T
    | undefined;
}

export function all<T = Record<string, unknown>>(
  sql: string,
  params: unknown[] = [],
): T[] {
  return getDb().prepare(sql).all(
    ...params as Parameters<ReturnType<DatabaseSync["prepare"]>["all"]>,
  ) as T[];
}

export function hasSeenJob(jobId: string): boolean {
  const row = get<{ id: string }>("SELECT id FROM seen_jobs WHERE id = ?", [
    jobId,
  ]);
  return Boolean(row);
}

export function recordSeenJob(job: SeenJobInput): void {
  const now = new Date().toISOString();
  const payloadJson = job.payload === undefined
    ? null
    : JSON.stringify(job.payload);
  run(
    `INSERT INTO seen_jobs (
       id, source, source_id, title, company, url, contact_email, match_score,
       status, payload_json, first_seen_at, last_seen_at, viewed_at, created_at, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       source = excluded.source,
       source_id = excluded.source_id,
       title = excluded.title,
       company = excluded.company,
       url = excluded.url,
       contact_email = excluded.contact_email,
       match_score = COALESCE(excluded.match_score, seen_jobs.match_score),
       status = excluded.status,
       payload_json = COALESCE(excluded.payload_json, seen_jobs.payload_json),
       last_seen_at = excluded.last_seen_at,
       viewed_at = excluded.viewed_at,
       updated_at = excluded.updated_at`,
    [
      job.id,
      job.source,
      job.sourceId ?? null,
      job.title,
      job.company ?? null,
      job.url ?? null,
      job.contactEmail ?? null,
      job.matchScore ?? null,
      job.status ?? "viewed",
      payloadJson,
      now,
      now,
      now,
      now,
      now,
    ],
  );
}

export function markSeenJobStatus(
  jobId: string,
  status: string,
  matchScore?: number,
): void {
  run(
    `UPDATE seen_jobs
     SET status = ?, match_score = COALESCE(?, match_score), updated_at = ?
     WHERE id = ?`,
    [status, matchScore ?? null, new Date().toISOString(), jobId],
  );
}

export function pruneOldSeenJobs(maxAgeMonths = 1): number {
  const cutoff = new Date();
  cutoff.setMonth(cutoff.getMonth() - maxAgeMonths);
  const result = run(
    `DELETE FROM seen_jobs WHERE datetime(viewed_at) < datetime(?)`,
    [cutoff.toISOString()],
  );
  return result.changes;
}

export function recordTelegramChat(
  chatId: number | string,
  chatType?: string,
): void {
  const normalizedChatId = String(chatId).trim();
  if (!normalizedChatId) return;
  const now = new Date().toISOString();
  run(
    `INSERT INTO telegram_chats (chat_id, chat_type, first_seen_at, last_seen_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(chat_id) DO UPDATE SET
       last_seen_at = excluded.last_seen_at,
       chat_type = COALESCE(excluded.chat_type, telegram_chats.chat_type)`,
    [normalizedChatId, chatType ?? null, now, now],
  );
}

export function listKnownTelegramChatIds(): string[] {
  return all<{ chat_id: string }>(
    `SELECT chat_id FROM telegram_chats
     ORDER BY first_seen_at ASC, chat_id ASC`,
  ).map((row) => row.chat_id);
}

export function getProfileCache(): ProfileCacheRow | null {
  const row = get<ProfileCacheRow>(
    "SELECT cv_hash, profile_json, provider, updated_at FROM profile_cache WHERE id = 1",
  );
  return row ?? null;
}

export function saveProfileCache(
  cvHash: string,
  profileJson: string,
  provider?: string,
): void {
  const now = new Date().toISOString();
  run(
    `INSERT INTO profile_cache (id, cv_hash, profile_json, provider, updated_at)
     VALUES (1, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       cv_hash = excluded.cv_hash,
       profile_json = excluded.profile_json,
       provider = excluded.provider,
       updated_at = excluded.updated_at`,
    [cvHash, profileJson, provider ?? null, now],
  );
}

export function isEmailSent(
  applicationId: string,
  jobId: string,
  contactEmail: string,
): boolean {
  const normalizedEmail = contactEmail.trim().toLowerCase();
  const row = get<{ id: string }>(
    `SELECT id FROM sent_emails
     WHERE id = ? OR (job_id = ? AND lower(contact_email) = lower(?))
     LIMIT 1`,
    [applicationId, jobId, normalizedEmail],
  );
  return Boolean(row);
}

export function recordSentEmail(input: SentEmailInput): void {
  const sentAt = input.sentAt ?? new Date().toISOString();
  run(
    `INSERT OR IGNORE INTO sent_emails (
       id, job_id, contact_email, subject, cover_letter, gmail_message_id, sent_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [
      input.id,
      input.jobId,
      input.contactEmail.trim().toLowerCase(),
      input.subject,
      input.coverLetter ?? null,
      input.gmailMessageId ?? null,
      sentAt,
    ],
  );
}

export function countSentEmailsSince(sinceIso: string): number {
  const row = get<{ count: number }>(
    "SELECT COUNT(*) AS count FROM sent_emails WHERE datetime(sent_at) >= datetime(?)",
    [sinceIso],
  );
  return Number(row?.count ?? 0);
}

export function getLastSentEmailAt(): string | null {
  const row = get<{ sent_at: string }>(
    "SELECT sent_at FROM sent_emails ORDER BY datetime(sent_at) DESC LIMIT 1",
  );
  return row?.sent_at ?? null;
}

export function recordApplication(input: {
  id: string;
  jobId: string;
  status: string;
  contactEmail?: string;
  payload?: unknown;
}): void {
  const now = new Date().toISOString();
  const payloadJson = input.payload === undefined
    ? null
    : JSON.stringify(input.payload);
  run(
    `INSERT INTO applications (id, job_id, status, contact_email, payload_json, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       status = excluded.status,
       contact_email = excluded.contact_email,
       payload_json = COALESCE(excluded.payload_json, applications.payload_json),
       updated_at = excluded.updated_at`,
    [
      input.id,
      input.jobId,
      input.status,
      input.contactEmail ?? null,
      payloadJson,
      now,
      now,
    ],
  );
}

export function getSeenJobCount(): number {
  const row = get<{ count: number }>("SELECT COUNT(*) AS count FROM seen_jobs");
  return Number(row?.count ?? 0);
}

export function getSentEmailCount(): number {
  const row = get<{ count: number }>(
    "SELECT COUNT(*) AS count FROM sent_emails",
  );
  return Number(row?.count ?? 0);
}

export function getPersistedJobCounts(): PersistedJobCounts {
  return {
    seenJobs: Number(
      get<{ count: number }>("SELECT COUNT(*) AS count FROM seen_jobs")
        ?.count ??
        0,
    ),
    applications: Number(
      get<{ count: number }>("SELECT COUNT(*) AS count FROM applications")
        ?.count ?? 0,
    ),
    sentEmails: Number(
      get<{ count: number }>("SELECT COUNT(*) AS count FROM sent_emails")
        ?.count ?? 0,
    ),
  };
}

export function deleteAllPersistedJobs(): PersistedJobCounts {
  const database = getDb();
  database.exec("BEGIN IMMEDIATE");
  try {
    const removed: PersistedJobCounts = {
      seenJobs: run("DELETE FROM seen_jobs").changes,
      applications: run("DELETE FROM applications").changes,
      sentEmails: run("DELETE FROM sent_emails").changes,
    };
    database.exec("COMMIT");
    return removed;
  } catch (error) {
    database.exec("ROLLBACK");
    throw error;
  }
}

export function getAllTableCounts(): AllTableCounts {
  return {
    ...getPersistedJobCounts(),
    profileCache: Number(
      get<{ count: number }>("SELECT COUNT(*) AS count FROM profile_cache")
        ?.count ??
        0,
    ),
    telegramChats: Number(
      get<{ count: number }>("SELECT COUNT(*) AS count FROM telegram_chats")
        ?.count ??
        0,
    ),
  };
}

/**
 * Removes every row from every table in one transaction. SQLite has no
 * TRUNCATE; DELETE is equivalent here (no AUTOINCREMENT sequences to reset).
 * Unlike `deleteAllPersistedJobs`, this also clears `profile_cache` (the
 * profile is re-extracted from `data/cv.md` on next load) and
 * `telegram_chats` (a chat is re-registered on its next message).
 */
export function truncateAllTables(): AllTableCounts {
  const database = getDb();
  database.exec("BEGIN IMMEDIATE");
  try {
    const removed: AllTableCounts = {
      seenJobs: run("DELETE FROM seen_jobs").changes,
      applications: run("DELETE FROM applications").changes,
      sentEmails: run("DELETE FROM sent_emails").changes,
      profileCache: run("DELETE FROM profile_cache").changes,
      telegramChats: run("DELETE FROM telegram_chats").changes,
    };
    database.exec("COMMIT");
    return removed;
  } catch (error) {
    database.exec("ROLLBACK");
    throw error;
  }
}

export type { JobPosting };
