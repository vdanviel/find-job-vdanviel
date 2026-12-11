# AGENTS.md - find-job-vdanviel Project Context

## Project Overview

**find-job-vdanviel** is a white-label, candidate-agnostic job search and
application agent built for **Deno 2.x (native TypeScript)**. It automates job
discovery, matching, and application via Telegram, AWS SQS, SMTP, and a
pluggable LLM factory.

**Key principle**: No candidate name, role, stack, location, language,
seniority, email, or professional summary is hard-coded. Everything is
discovered from `data/cv.md` and job openings.

---

## Architecture

```
src/
├── main.ts                          # Startup, watcher, SQS, Telegram, cron, shutdown
├── config/env.ts                    # Env loading/defaults; no app-level AWS credentials
├── db/database.ts                   # SQLite schema + helpers + retention (WAL mode)
├── bot/telegram.ts                  # Grammy bot + commands + natural language + approvals
├── jobs/dailyRoutine.ts             # Search/scoring/contact/cover-letter/SQS + matching
├── workers/sqsConsumer.ts           # SQS consumer + retry/DLQ + idempotency + status
├── services/
│   ├── profile/ProfileExtractor.ts  # CV parsing/profile schema + cache + watcher
│   ├── llm/
│   │   ├── LLMProvider.ts           # Interface: chatCompletion + generateStructuredJSON
│   │   ├── LLMFactory.ts            # Factory for 4 providers
│   │   ├── providers/OpenRouterProvider.ts
│   │   ├── providers/GroqProvider.ts
│   │   ├── providers/OllamaProvider.ts
│   │   └── providers/BedrockProvider.ts
│   ├── queue/SQSService.ts          # AWS SDK v3 SQS client (no manual credentials)
│   └── mailer/SMTPMailer.ts         # Nodemailer + idempotency + randomized delays
└── scrapers/                        # Modular connectors + contact extraction + aggregation
    ├── types.ts                     # JobPosting, ScraperQuery, Scraper interfaces
    ├── ScraperManager.ts            # Concurrent scrapers, error isolation, dedup
    ├── contactExtractor.ts          # Email extraction from descriptions/metadata
    └── [32 scraper implementations] # Brazil + international sources
```

---

## Technology Stack

| Layer       | Technology                                                 |
| ----------- | ---------------------------------------------------------- |
| Runtime     | Deno 2.x (native TypeScript, no `node_modules` by default) |
| Database    | SQLite (node:sqlite, WAL mode, busy_timeout=5000)          |
| Queue       | AWS SQS (SDK v3, default credential chain, long polling)   |
| Bot         | Grammy (Telegram long polling)                             |
| Email       | Nodemailer (generic SMTP, TLS/STARTTLS auto-detection)     |
| LLM         | Pluggable: OpenRouter, Groq, Ollama, Amazon Bedrock        |
| Scheduling  | Deno.cron (requires `--unstable-cron`)                     |
| Testing     | Deno.test (std/assert)                                     |
| Lint/Format | `deno fmt`, `deno lint`, `deno check`                      |

---

## Core Concepts

### 1. CV-Driven Profile Extraction

- **Source**: `data/cv.md` (structured Markdown template; `CV_MD_PATH`)
- **PDF→Markdown startup fallback**: If output Markdown at `CV_MD_PATH` is
  missing/blank and `CV_PDF_PATH` (`data/cv.pdf` by default) points to a PDF,
  extract local PDF text into `CV_MD_PATH`; existing non-empty Markdown is never
  overwritten at startup. No OCR; scanned PDFs need OCR/manual Markdown;
  extracted output needs human review.
- **Pattern-structured output**: When `data/cv-pattern.md` exists (default:
  `<dir of CV_MD_PATH>/cv-pattern.md`), the generated Markdown is built from
  that pattern: pattern headings and non-placeholder lines are preserved, and
  each pattern section is filled with the matching content from the extracted
  PDF text. Without the pattern file, the extracted text is written as-is.
- **`/refresh` forced rebuild**: Telegram `/refresh` re-extracts `CV_PDF_PATH`
  and overwrites `CV_MD_PATH` from scratch (ignores the non-empty guard), then
  replies with the conversion status plus the current profile. The profile is
  force-reloaded (SHA-256 cache bypassed) only when the conversion status is
  `converted`. Statuses: `converted`, `pdf_missing`, `pdf_not_file`, `no_text`,
  `failed`; on the last four, existing Markdown is kept, the reply carries a
  warning, and the profile is reloaded normally (cache used when CV content is
  unchanged). Startup behavior is unchanged (never overwrites non-empty
  Markdown).
- **On startup**: Reads CV Markdown, extracts profile via LLM (or heuristic
  fallback)
- **Caching**: SQLite cache keyed by SHA-256 of CV content
- **Watcher**: `Deno.watchFs` monitors CV file changes (debounced 500ms). The
  `cv.md` write from `/refresh` triggers it, but watcher-triggered reloads are
  suppressed for ~5s to avoid a second LLM extraction and Telegram notification.
- **No fabrication**: Heuristic fallback only uses facts from CV; never invents
  experience

### 2. Job Search & Scoring Pipeline

```
Daily Routine (Deno.cron @ DAILY_CRON, default 0 9 * * *)
  1. Build search keywords from profile + optional user query
  2. ScraperManager runs all scrapers concurrently (Promise.allSettled)
  3. Normalize + deduplicate jobs (by id, canonical URL, title+company)
  4. For each job: score match (0-100), extract contact emails (incl. page fetch)
  5. No score filter: queue every job with a contact email; unseen jobs are
     processed most recent first (`postedAt` descending, undated last, match
     score breaks ties) and the MAX_JOBS_PER_RUN cap (default 50) applies to
     the most recent unseen jobs — same ordering as `/positions`
  6. Generate cover letter in job's language
  7. Publish validated job_application message to SQS
```

### 3. SQS Producer + Consumer

- **Producer** (dailyRoutine): Publishes `job_application` messages with full
  metadata
- **Consumer** (sqsConsumer): Long polling (WaitTimeSeconds=20), visibility
  timeout handling
- **Idempotency**: SQLite `sent_emails` table (unique on job_id + contact_email)
- **Retry/DLQ**: Max receive count (default 3), explicit DLQ support,
  ChangeMessageVisibility
- **FIFO support**: MessageGroupId/MessageDeduplicationId when queue URL ends in
  `.fifo`

### 4. Email Sending (SMTPMailer)

- Generic SMTP (any provider), TLS auto-detection (port 465=SSL, 587=STARTTLS)
- Daily cap: `MAX_EMAILS_PER_DAY` (default 40)
- Randomized delays: `MIN_SEND_DELAY_MS` (30s) to `MAX_SEND_DELAY_MS` (120s)
- Attaches the per-language CV derived from the message languages
  (`src/utils/language.ts` + `SMTPMailer`): Portuguese jobs →
  `data/cv/CV_PTBR.pdf` (`CV_PDF_PATH_PTBR`), everything else →
  `data/cv/CV_EN.pdf` (`CV_PDF_PATH_EN`); falls back to the other variant, then
  legacy `data/cv.pdf` (`CV_PDF_PATH`), throwing `MissingCVAttachmentError` only
  when no candidate exists. Recipient-facing filename is always `cv.pdf`. Cover
  letters follow the same rule (Brazilian Portuguese vs English)
- Telegram notifications for sent/failed/duplicate/skipped

### 5. Telegram Bot (grammy)

- **Incoming chats**: not restricted
- **Notification destination**: all chats registered when they send `/start` or
  any message (no fixed chat id)
- **Commands**: `/start`, `/help`, `/profile`, `/refresh`, `/positions`,
  `/daily`, `/status`, `/stats`, `/prune`, `/delete` (inline confirmation;
  purges the main SQS queue, then truncates ALL tables — `seen_jobs`,
  `applications`, `sent_emails`, `profile_cache`, `telegram_chats` — in one
  transaction, reporting per-step failures; send `/start` again afterwards to
  re-register the chat, and the profile is re-extracted from the CV on next
  load)
- **`/positions`**: bare `/positions` returns only profile-gated jobs (match
  score at or above `MIN_MATCH_SCORE`; the evaluation cap is spent on the most
  heuristic-relevant jobs), while `/positions <term>`, area buttons and
  natural-language search are ungated browsing that only returns jobs literally
  mentioning the term (accent-insensitive; `js` ↔ `javascript`); most recent
  jobs first (`postedAt` descending; jobs without a valid date go last, match
  score breaks ties), 5 at a time; the shown `Link:` is the specific posting
  `url` (listing pages are excluded at scrape time); skips contact enrichment
  (`skipContactEnrichment`), records nothing as seen (`recordSeen: false`), and
  caps evaluations at 50 jobs (`recentFirst` + `maxEvaluations`; browsing caps
  by recency, gated caps by relevance)
- **`/refresh`**: force-rebuilds `data/cv.md` from the PDF and replies with
  status + current profile; forces a profile reload (cache bypass) only when the
  conversion status is `converted`, otherwise reloads normally; see CV-Driven
  Profile Extraction above
- **Free conversation**: Natural language job search
- **Approval flow**: `REQUIRE_TELEGRAM_APPROVAL=true` → inline buttons ✅/✏️/❌
  per message; editing replaces only `coverLetter`, redisplays it, and requires
  explicit approval; actual edited body is sent and recorded
- **Notifications**: Queued/sent/failed/duplicate/skipped, daily summary, CV
  updates

---

## Scrapers (32 sources)

### Brazil

| Scraper       | Source        | Config                                      |
| ------------- | ------------- | ------------------------------------------- |
| Gupy          | gupy          | Public API                                  |
| Solides       | solides       | `FEEDZ_COMPANIES` slugs/URLs                |
| Kenoby        | kenoby        | `KENOBY_COMPANIES` slugs/URLs               |
| Feedz         | feedz         | `FEEDZ_COMPANIES` slugs/URLs                |
| Programathor  | programathor  | Public board                                |
| GeekHunter    | geekhunter    | Public API                                  |
| GitHub Brasil | github-brasil | `GITHUB_TOKEN`, `GITHUB_JOB_REPOSITORIES`   |
| InfoJobs BR   | infojobs-br   | Public                                      |
| InHire        | inhire        | Public API per tenant; `INHIRE_TENANTS`     |
| Pandapé       | pandape       | Per-tenant SSR+JSON-LD; `PANDAPE_COMPANIES` |
| Trampos.co    | trampos       | Public JSON feed (local keyword filter)     |
| Get on Board  | get-on-board  | Public API v0 search (no key)               |

### International / Global Remote

| Scraper          | Source          | Config                                                           |
| ---------------- | --------------- | ---------------------------------------------------------------- |
| Remotive         | remotive        | Public API                                                       |
| Arbeitnow        | arbeitnow       | Public API                                                       |
| Jobicy           | jobicy          | Public API                                                       |
| RemoteOK         | remoteok        | Public API                                                       |
| We Work Remotely | weworkremotely  | Public API                                                       |
| Web Search       | web-search      | `WEB_SEARCH_PROVIDER` (brave/tavily/custom) + API keys           |
| Greenhouse       | greenhouse      | Public API (no key); `GREENHOUSE_BOARDS` overrides defaults      |
| Lever            | lever           | Public API (no key); `LEVER_COMPANIES` overrides defaults        |
| Ashby            | ashby           | Public API (no key); `ASHBY_BOARDS` overrides defaults           |
| Workable         | workable        | Public cross-employer search API (no key)                        |
| SmartRecruiters  | smartrecruiters | Public Posting API; `SMARTRECRUITERS_COMPANIES` (case-sensitive) |
| Breezy HR        | breezy-hr       | Keyless feed `/{company}.breezy.hr/json`; `BREEZY_COMPANIES`     |
| Recruitee        | recruitee       | Careers-site API; `RECRUITEE_COMPANIES`                          |
| Teamtailor       | teamtailor      | Public `/jobs.json` feed; `TEAMTAILOR_HOSTS`                     |
| Himalayas        | himalayas       | Public API (optional `HIMALAYAS_API_KEY`)                        |
| Working Nomads   | working-nomads  | Public feed (local keyword filter)                               |
| 4 Day Week       | 4dayweek        | Public API v2 (no key)                                           |
| Hacker News      | hacker-news     | Algolia + Firebase (no key); latest "Who is hiring" thread       |

### API Aggregators & Scraped Boards (opt-in by env)

| Scraper | Source  | Kind (API vs Scraping) + Config                                                                      |
| ------- | ------- | ---------------------------------------------------------------------------------------------------- |
| Adzuna  | adzuna  | **API** REST/JSON (`/jobs/br/search/1`); `ADZUNA_APP_ID`+`ADZUNA_APP_KEY`, `ADZUNA_COUNTRY=br`       |
| JSearch | jsearch | **API** via RapidAPI (Google Jobs); `JSEARCH_API_KEY`. Free Basic = 200 req/month → 1 request/search |

**Not implemented (no reliable public API, validated 2026-12-10):** Catho and
Vagas.com.br (HTML-only, anti-bot), APInfo (HTML + aggressive rate limit),
Revelo (BR board gone), Coodesh (session-token API), Torre (key-gated, no
keyword search), Wellfound/Built In/Y Combinator Work at a Startup (no public
API, fragile HTML), Compleo (per-tenant, no public discovery), and
`remoteintech` (company directory, not a job board).

**ScraperManager**: Runs all concurrently, isolates errors, normalizes fields,
extracts contacts, deduplicates.

---

## Environment Variables (Required)

```env
# Core (required)
SQS_QUEUE_URL=
SQS_DLQ_URL=
TELEGRAM_BOT_TOKEN=
SMTP_HOST=
SMTP_PORT=465
SMTP_FROM=

# SMTP Auth (if SMTP_AUTH=true)
SMTP_USER=
SMTP_PASS=

# LLM Provider (one of: openrouter, groq, ollama, amazon-bedrock)
LLM_PROVIDER=openrouter
OPENROUTER_API_KEY=
OPENROUTER_MODEL=openai/gpt-4o-mini

# Optional
AWS_REGION=us-east-1
AWS_PROFILE=
DAILY_CRON="0 9 * * *"
MIN_MATCH_SCORE=10
MAX_JOBS_PER_RUN=50
MAX_AGE_DAYS=30
DB_PATH=./db/find-job-vdanviel.db
CV_MD_PATH=./data/cv.md
CV_PDF_PATH=./data/cv.pdf
CV_PDF_PATH_PTBR=./data/cv/CV_PTBR.pdf
CV_PDF_PATH_EN=./data/cv/CV_EN.pdf
REQUIRE_TELEGRAM_APPROVAL=false
APPROVAL_TIMEOUT_MINUTES=60
MAX_EMAILS_PER_DAY=40
MIN_SEND_DELAY_MS=30000
MAX_SEND_DELAY_MS=120000
```

**AWS Credentials**: Uses AWS SDK v3 Default Credential Provider Chain (env vars
`AWS_ACCESS_KEY_ID` / `AWS_SECRET_ACCESS_KEY` / `AWS_SESSION_TOKEN`,
`AWS_PROFILE`, `~/.aws`, SSO, IMDSv2, ECS/EKS, web identity). Optional
`AWS_ACCESS_KEY_ID` + `AWS_SECRET_ACCESS_KEY` may be set in `.env` / environment
(e.g. Lightsail IAM user `find-job-vdanviel-app`); `.env` is gitignored -
**never commit** real keys. App code does not read, rename, or forward
credentials. Canonical names are fixed by AWS SDK v3; do not invent aliases.

---

## Data Flow Summary

```
┌─────────────┐     ┌──────────────┐     ┌─────────────┐
│  data/cv.md │────▶│ProfileExtractor│───▶│  SQLite     │
└─────────────┘     │  (LLM/Heuristic)│   │ profile_cache│
                    └───────┬───────┘     └─────────────┘
                            │
                            ▼
┌─────────────┐     ┌──────────────┐     ┌─────────────┐
│  Scrapers   │◀───│ ScraperManager │───▶│  JobPosting[]│
│ (32 sources)│     │ (concurrent)   │     │ (normalized) │
└─────────────┘     └──────────────┘     └──────┬──────┘
                                                 │
                            ┌────────────────────┘
                            ▼
                    ┌───────────────┐
                    │ dailyRoutine  │
                    │ - match score │
                    │ - contact ext │
                    │ - cover letter│
                    └───────┬───────┘
                            │
                            ▼
                    ┌───────────────┐
                    │   AWS SQS     │
                    │ (job_application)│
                    └───────┬───────┘
                            │
                            ▼
                    ┌───────────────┐
                    │ sqsConsumer   │
                    │ - SMTP send   │
                    │ - idempotency │
                    │ - retry/DLQ   │
                    └───────┬───────┘
                            │
                            ▼
                    ┌───────────────┐
                    │  Telegram     │
                    │ notifications │
                    └───────────────┘
```

---

## Development Commands

```bash
# Setup
cp .env.example .env
# Edit .env, data/cv.md, add data/cv.pdf
mkdir -p data db

# Verify Deno 2.x
deno --version

# Development (watch mode)
deno task dev

# Production
deno task start

# Validation
deno fmt
deno check src/main.ts
deno test --allow-read --allow-write --allow-env --allow-net --allow-ffi --allow-sys tests/
deno lint
docker compose config
```

**Deno permissions**: Explicit `--allow-read`, `--allow-write`, `--allow-env`,
`--allow-net`, `--allow-ffi`, `--allow-sys`, `--unstable-cron`. No `-A`.

---

## Testing

```bash
# All tests
deno test --allow-read --allow-write --allow-env --allow-net --allow-ffi --allow-sys tests/

# Specific test file
deno test --allow-read --allow-write --allow-env --allow-net --allow-ffi --allow-sys tests/db/database.test.ts
```

**Test patterns**:

- Uses `Deno.test` with `jsr:@std/assert`
- In-memory SQLite (`:memory:`) for isolation
- Tests: schema, seen-job pruning, profile cache, contact extraction, RSS
  parsing, ScraperManager, daily routine, mailers, queue, profile extractor, LLM
  JSON

---

## Docker / Production

```bash
docker compose build
docker compose up -d
docker compose logs -f

# Stop (keep DB volume)
docker compose down

# Stop + destroy DB (destructive!)
docker compose down -v
```

**Dockerfile**: `denoland/deno:2`, caches `src`, creates `/app/data` +
`/app/db`, runs `deno task start`. **Volumes**: `./data:/app/data`,
`app_db:/app/db`, optional `${HOME}/.aws:/root/.aws:ro` **Security**: No secrets
in image/compose; `.env` supplies runtime values.

---

## Terraform / AWS Production (Lightsail)

See `terraform/README.md` for:

- Lightsail instance + Docker Compose + SSM hybrid
- GitHub Actions deploy (OIDC + SSM)
- Least-privilege IAM (SQS + optional Bedrock)
- SQS + DLQ creation
- SSM hybrid activation (one-time manual step)

**Key differences from EC2**:

- Lightsail (simpler networking, fixed pricing)
- No inbound ports after setup (SSM only)
- IAM user for app credentials (no instance profile)
- GitHub OIDC + SSM deploy on push to main

---

## Code Patterns & Conventions

### TypeScript

- **Strict mode**: `"strict": true` in deno.json
- **Imports**: Full `.ts` extensions, JSR/npm specifiers (`jsr:@std/assert`,
  `npm:nodemailer`)
- **Error handling**: `try/catch` with `formatError(error)` helper (returns
  `error.message` or `String(error)`)
- **Async**: `async/await` throughout, `Promise.allSettled` for concurrent
  scrapers
- **Types**: Interfaces for public APIs, `type` for unions/aliases

### Database

- **Singleton pattern**: `let db: DatabaseSync | null = null` with
  `initDatabase()` / `getDb()` / `closeDatabase()`
- **WAL mode**:
  `PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;`
- **Prepared statements**: `db.prepare(sql).run(...)` / `.get(...)` /
  `.all(...)`
- **Upserts**: `ON CONFLICT DO UPDATE SET`
- **Indexes**: On `viewed_at`, `source`, `status`, `contact_email`, `sent_at`,
  `job_id`

### Environment Config (`src/config/env.ts`)

- **Getter pattern**: `get env.VAR()` computes on access (reactive to env
  changes)
- **Helpers**: `getEnv`, `requireEnv`, `getBoolean`, `getOptionalBoolean`,
  `getInteger`, `getList`
- **Dotenv loader**: `loadDotEnv()` - loads `.env` without overwriting existing
  process env
- **No AWS credential reads**: `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`,
  `AWS_SESSION_TOKEN`, `AWS_PROFILE` are NOT read or passed here; AWS SDK v3
  handles credential chain. `loadDotEnv()` may load them from `.env` into
  process env for SDK discovery; never log or expose values.

### Scrapers

- **Interface**:
  `Scraper { name, source, search(query): Promise<JobPosting[]> }`
- **Factory**: `createDefaultScrapers()` returns array of 32 scrapers
- **Error isolation**: `Promise.allSettled` - one scraper failure doesn't stop
  others
- **Normalization**: `normalizeAndDedupeJobs()` - by id, canonical URL,
  title+company
- **Contact extraction**: `extractContactEmails()` - filters noreply, support,
  admin, etc.

### LLM Providers

- **Interface**: `LLMProvider { chatCompletion, generateStructuredJSON }`
- **Factory**: `LLMFactory.create(provider)` - switches on `LLM_PROVIDER`
- **Structured output**: JSON schema validation via
  `generateStructuredJSON<T>(schema)`
- **Temperature**: 0 for deterministic extraction (profile, cover letter,
  scoring)

---

## Key Files to Understand

| File                                       | Purpose                                                                                                                           |
| ------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------- |
| `src/main.ts`                              | Application entry, wiring, cron jobs, shutdown                                                                                    |
| `src/config/env.ts`                        | All environment configuration                                                                                                     |
| `src/db/database.ts`                       | SQLite schema, helpers, retention                                                                                                 |
| `src/services/profile/ProfileExtractor.ts` | CV parsing, LLM/heuristic extraction, caching, watcher                                                                            |
| `src/services/profile/CvPdfToMarkdown.ts`  | PDF→Markdown: startup fallback (absent/blank) + forced `/refresh` rebuild; output structured by `data/cv-pattern.md` when present |
| `src/jobs/dailyRoutine.ts`                 | Core search/scoring/cover-letter/SQS pipeline                                                                                     |
| `src/workers/sqsConsumer.ts`               | SQS consumer, retry, DLQ, idempotency                                                                                             |
| `src/services/queue/SQSService.ts`         | SQS client wrapper                                                                                                                |
| `src/services/mailer/SMTPMailer.ts`        | SMTP sending with delays, caps, idempotency                                                                                       |
| `src/bot/telegram.ts`                      | Telegram bot, commands, approvals                                                                                                 |
| `src/scrapers/ScraperManager.ts`           | Scraper orchestration, normalization, dedup                                                                                       |
| `src/scrapers/types.ts`                    | Core types: JobPosting, ScraperQuery, Scraper                                                                                     |

---

## Security & Privacy Notes

- **Secrets**: Only in environment/secret manager, never in SQLite/logs/commits
- **AWS**: No manual credentials; default credential chain only
- **CV data**: `data/cv.md` (source) + `data/cv/CV_PTBR.pdf` /
  `data/cv/CV_EN.pdf` (per-language attachments; legacy `data/cv.pdf` for
  PDF→Markdown conversion/fallback) - user-controlled, gitignored/dockerignored
- **Database**: Contains profile summary, job descriptions, contacts, generated
  letters - protect backups/disk encryption
- **Retention**: `seen_jobs` older than 1 month pruned; consider retention for
  `sent_emails`, `applications`, `profile_cache`, SQS DLQ in regulated
  deployments
- **Contacts**: Only extracted from public job material; no implied consent -
  apply jurisdiction spam/privacy laws

---

## Common Tasks

### Add a New Scraper

1. Create `src/scrapers/newsource.ts` exporting
   `scrapeNewSource(query: ScraperQuery): Promise<JobPosting[]>`
2. Implement `Scraper` interface: `{ name, source, search }`
3. Add to `createDefaultScrapers()` in `ScraperManager.ts`
4. Add source to `JobSource` union in `types.ts`

### Add a New LLM Provider

1. Create `src/services/llm/providers/NewProvider.ts` implementing `LLMProvider`
2. Add case to `LLMFactory.create()` in `LLMFactory.ts`
3. Add provider name to `LLMProviderName` type in `env.ts`
4. Add env vars for API key/model in `env.ts`

### Modify Job Scoring

Edit `src/jobs/dailyRoutine.ts` - look for `calculateMatchScore()` and cover
letter generation.

### Change Database Schema

Edit `schema` constant in `src/db/database.ts` - add columns/tables, create
migrations if needed.

---

## Troubleshooting

| Issue                         | Check                                                                                                |
| ----------------------------- | ---------------------------------------------------------------------------------------------------- |
| "LLM provider not configured" | Verify `LLM_PROVIDER` + required API key env vars                                                    |
| No jobs found                 | Check scraper logs; verify `KENOBY_COMPANIES`/`FEEDZ_COMPANIES`/`GITHUB_TOKEN`/`WEB_SEARCH_PROVIDER` |
| Emails not sending            | Check `SMTP_*` vars; `MAX_EMAILS_PER_DAY`; `sent_emails` table for duplicates; SQS consumer logs     |
| Telegram not working          | Verify `TELEGRAM_BOT_TOKEN`; send `/start` to register a chat; check bot logs                        |
| SQS errors                    | Verify queue URLs, AWS credentials (default chain), region, IAM permissions                          |
| DB locked                     | Ensure single consumer instance; check WAL mode; `PRAGMA busy_timeout`                               |

---

## Project-Specific Guidelines for Agents

1. **Never hard-code candidate info** - everything comes from `data/cv.md`
2. **Never invent facts in LLM prompts** - system prompts explicitly forbid
   fabrication
3. **Use heuristic fallback** when LLM unavailable - but mark source as
   "heuristic"
4. **Isolate scraper errors** - one bad scraper shouldn't break the pipeline
5. **Idempotency first** - check `sent_emails` before sending, use
   `INSERT OR IGNORE`
6. **Explicit permissions** - no `-A` in Deno; only required allow-flags
7. **AWS credentials via SDK** - never read `AWS_ACCESS_KEY_ID` /
   `AWS_SECRET_ACCESS_KEY` in code; optional env/`.env` values are handed to AWS
   SDK v3 chain, not app-level reads
8. **SQLite WAL mode** - required for concurrent read/write
9. **Randomized delays** - respect SMTP provider limits, prevent spam flags
10. **Structured logging** - use `console.info/warn/error` with contextual
    prefixes (`[scraper:name]`, etc.)

---

## File Structure Reference

```
find-job-vdanviel/
├── .env.example                 # Template (no secrets)
├── .gitignore
├── AGENTS.md                    # This file
├── README.md                    # Full documentation
├── deno.json                    # Tasks, compiler, lint config
├── deno.lock                    # Dependency lockfile
├── Dockerfile                   # denoland/deno:2
├── docker-compose.yml           # Production compose
├── data/
│   ├── cv.md                    # CV template (user edits)
│   ├── cv-pattern.md           # CV structure pattern (optional)
│   └── cv.pdf                   # PDF resume (user provides)
├── db/
│   └── find-job-vdanviel.db     # SQLite (gitignored)
├── src/                         # Source code (see architecture above)
├── tests/                       # Deno tests
└── terraform/                   # AWS Lightsail infrastructure
```

---

_Generated from project analysis. Keep updated as project evolves._
