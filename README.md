# find-job-vdanviel

White-label, candidate-agnostic job search and application agent for **Deno 2.x
(native TypeScript)**, **Telegram**, **AWS SQS**, generic **SMTP**, local
**SQLite**, public Brazilian + international job sources, and a pluggable LLM
factory.

No candidate name, role, stack, location, language, seniority, email, or
professional summary is hard-coded. Everything relevant is discovered from
**`data/cv.md`** and the job openings. Fill `data/cv.md`, or provide
`data/cv.pdf` when `data/cv.md` is missing or blank; configure `.env`, and run.
On startup, extractable PDF text can be converted into `data/cv.md`, but
non-empty Markdown is never overwritten. Telegram `/refresh` force-rebuilds
`data/cv.md` from the PDF and reloads the profile, bypassing the SHA-256 cache
only when the conversion succeeds. Application emails attach the per-language CV
matching the job: `data/cv/CV_PTBR.pdf` for Portuguese-language jobs and
`data/cv/CV_EN.pdf` for every other job (always sent with filename `cv.pdf`).

> Only send applications to people/opportunities where you have a legitimate
> interest and permission. Respect each job site's terms, robots policies,
> privacy rules, anti-spam law, and your SMTP provider's sending limits.
> Generated cover letters are checked by you when
> `REQUIRE_TELEGRAM_APPROVAL=true`, but this project does not verify
> legal/eligibility requirements or guarantee that a generated claim is
> appropriate. Generated letters are instructed to use only evidence in your CV.

---

## Features

- **CV-driven profile extraction**
  - On startup, reads `data/cv.md`.
  - At startup, if the output Markdown file at `CV_MD_PATH` (`data/cv.md` by
    default) is missing or blank and `CV_PDF_PATH` (`data/cv.pdf` by default)
    points to a PDF, extracts PDF text into Markdown, structured by
    `data/cv-pattern.md` when that pattern exists (headings and structural lines
    from the pattern are preserved; each pattern section is filled with the
    matching extracted content). Existing non-empty Markdown is preserved;
    conversion failure or image-only/scanned PDFs leave Markdown unchanged.
  - Telegram `/refresh` force-rebuilds `data/cv.md` from the PDF, overwriting
    existing Markdown, and replies with the conversion status plus the extracted
    profile. It force-reloads the profile (bypasses the SHA-256 cache) only when
    the conversion reports `converted`; otherwise the profile is reloaded
    normally from the existing Markdown (cache used if unchanged). If the PDF is
    missing/not a file, has no extractable text, or extraction fails, existing
    Markdown is kept and the reply carries a warning.
  - Re-reads and re-extracts when the Markdown file is created/modified/removed.
  - LLM extraction fields: `targetPositions`, `seniority`, `stackSkills`,
    `languages`, `preferredLocations`, `professionalSummary`, plus
    `searchKeywords`.
  - SQLite cache keyed by SHA-256 of CV content.
  - Honest heuristic fallback if LLM extraction is unavailable; personalized
    applications are **not** fabricated when no LLM is configured.
- **Telegram** (`grammy`)
  - Incoming messages are accepted from any chat; a chat is registered when it
    sends `/start` or any message, and app-initiated notifications and approval
    requests go to every registered chat.
  - Commands: `/start`, `/help`, `/id`, `/profile`, `/refresh`, `/positions`,
    `/daily`, `/status`, `/stats`, `/prune`, `/delete`.
  - `/positions` (bare) returns only profile-matching jobs (match score at or
    above `MIN_MATCH_SCORE`), most recent first (`postedAt` descending; undated
    jobs last), paged 5 at a time. `/positions <term>`, the area buttons and
    natural-language search instead browse ungated jobs that literally mention
    the term. Each job's link is its specific posting URL. It does not enrich
    contacts or record jobs as seen.
  - Free conversation and natural-language job search.
  - Brazil + abroad searches.
  - Notifications for queued/sent/failed/duplicate/skipped applications, daily
    summary, CV updates.
  - Optional per-message **approval/rejection/editing** with inline buttons
    (`REQUIRE_TELEGRAM_APPROVAL=true`); **Editar** replaces only the email body,
    redisplays it, and still requires explicit approval before SMTP.
- **Daily `Deno.cron` routine**
  - Schedule `DAILY_CRON` (default `0 9 * * *`).
  - Scrape new jobs using keywords/languages derived from the CV plus runtime
    query.
  - Evaluate match score, reasons, concerns, missing requirements,
    seniority/location fit, and job language.
  - No match-score filter: every evaluated job with a public contact email is
    queued for approval; jobs without one are skipped.
  - Discover public recruitment/HR contact emails in metadata/description/detail
    pages.
  - Generate a personalized cover letter **in the language of the job opening**;
    no invented experience, credentials, employers, salary, or skills.
  - Publish validated `job_application` messages to **AWS SQS**.
- **SQS producer + consumer**
  - `@aws-sdk/client-sqs`, AWS SDK v3.
  - `new SQSClient({ region: env.AWS_REGION })`; **no `credentials` object**.
  - Long polling (`WaitTimeSeconds=20`), `VisibilityTimeout`,
    `ChangeMessageVisibility`.
  - `SQS_QUEUE_URL`, `SQS_DLQ_URL`, `SQS_VISIBILITY_TIMEOUT`,
    `SQS_MAX_RECEIVE_COUNT`.
  - Consumer sends, then deletes SQS message. Duplicate/rejected messages are
    safely deleted; transient failures remain for retry; poison/max-retry
    messages can be sent to DLQ.
  - FIFO `MessageGroupId` / `MessageDeduplicationId` when queue URL ends
    `.fifo`.
- **Generic SMTP** (`nodemailer`)
  - `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM`,
    `SMTP_FROM_NAME`.
  - Arbitrary provider ports; `SMTP_SECURE`, `SMTP_REQUIRE_TLS`, `SMTP_AUTH`
    control TLS/authentication; `SMTP_FROM` falls back to `SMTP_USER`.
  - TLS auto-default: `secure=true` on port `465`; `requireTLS=true` on port
    `587` unless `secure=true`. Port `465` uses TLS on connect; port `587` uses
    STARTTLS; provider-specific ports are supported.
  - Authentication can be disabled for permitted unauthenticated relays with
    `SMTP_AUTH=false`. From addressing is independent of SMTP auth.
  - **Gmail example:** `SMTP_HOST=smtp.gmail.com`, `SMTP_PORT=465` or `587`,
    `SMTP_USER`, `SMTP_PASS` = Google App Password (not account password),
    `SMTP_FROM`. Port `465` uses SSL; port `587` uses STARTTLS. Gmail App
    Password spaces are stripped when host is `smtp.gmail.com`.
  - Per-language CV attachment: `data/cv/CV_PTBR.pdf` for Portuguese jobs,
    `data/cv/CV_EN.pdf` otherwise (`CV_PDF_PATH_PTBR`/`CV_PDF_PATH_EN`;
    `/app/data/cv/...` in Docker), falling back to the other variant and then to
    the legacy `CV_PDF_PATH` (`data/cv.pdf`) when a file is missing.
  - `MAX_EMAILS_PER_DAY=40`.
  - Randomized delays between sends (`MIN_SEND_DELAY_MS`, `MAX_SEND_DELAY_MS`;
    defaults 30s–120s).
  - Local `sent_emails` idempotency keyed by application id + job id + contact
    email.
  - Sent-today checks, SMTP sends, retry handling, Telegram notification.
- **Persistent SQLite**
  - `node:sqlite`; DB at `DB_PATH`, Docker `/app/db/find-job-vdanviel.db`,
    volume `/app/db`.
  - `seen_jobs`, `profile_cache`, `sent_emails`, `applications`,
    `telegram_chats`.
  - `pruneOldSeenJobs(1)` removes `seen_jobs.viewed_at` older than one month.
    Runs at daily-routine startup, `/prune`, separate daily cron, and app
    startup. `Deno.cron` scheduled cleanup runs at `17 3 * * *`.
  - `/delete` (with inline confirmation) purges the main SQS queue and removes
    **all** rows from **all** tables (`seen_jobs`, `applications`,
    `sent_emails`, `profile_cache`, `telegram_chats`) in one transaction,
    reporting per-step failures. Confirming also clears the local email
    idempotency history, so jobs may be re-applied on the next daily run; send
    `/start` again afterwards to re-register the chat (the profile is
    re-extracted from the CV on next load). Purging requires `sqs:PurgeQueue` on
    the main queue and is subject to the AWS 60s purge cooldown.
  - Local process locks + DB uniqueness reduce duplicate sends; external side
    effects and database writes cannot be committed in one transaction with
    SMTP.
- **Job scrapers** (30) in `src/scrapers/`
  - **Brazil:** `gupy`, `solides`, `kenoby`, `feedz`, `programathor`,
    `geekhunter`, `githubBrasil`, `infojobsBr`, `inhire`, `pandape`, `trampos`,
    `getOnBoard`.
  - **International/global remote:** `remotive`, `arbeitnow`, `jobicy`,
    `remoteok`, `weworkremotely`, `webSearch`, `greenhouse`, `lever`, `ashby`,
    `workable`, `smartRecruiters`, `breezyHr`, `recruitee`, `teamtailor`,
    `himalayas`, `workingNomads`, `fourDayWeek`, `hackerNews`.
  - `ScraperManager` runs connectors concurrently, isolates errors, normalizes
    fields, extracts contacts, deduplicates by id/canonical URL/title+company,
    optionally filters recency.
  - `contactExtractor` scans descriptions + metadata + `mailto:` + obfuscated
    forms, returns valid recruitment/HR emails, ranks
    HR/recruiting/jobs/careers/talent contacts, filters `noreply@`, `no-reply@`,
    `no_reply@`, `donotreply`, `support@`, `admin@`, `webmaster@`,
    `postmaster@`, `mailer-daemon`, `unsubscribe`, placeholders, example
    domains, image-like domains, etc.
- **Optional scraper configuration**
  - `KENOBY_COMPANIES` / `FEEDZ_COMPANIES`: comma-separated company slugs or
    full public board URLs.
  - `GITHUB_TOKEN`: optional token for GitHub search rate limits.
  - `GITHUB_JOB_REPOSITORIES`: comma-separated `owner/repo` list; defaults to
    `backend-br/vagas`, `frontendbr/vagas`, `react-brasil/vagas`,
    `phpdevbr/vagas`, `qa-brasil/vagas`, `androiddevbr/vagas`,
    `dotnetdevbr/vagas`. (`remoteintech/remote-jobs` is a company directory, not
    a job board, so it is not scraped.)
  - `GREENHOUSE_BOARDS` / `LEVER_COMPANIES` / `ASHBY_BOARDS` /
    `SMARTRECRUITERS_COMPANIES` / `BREEZY_COMPANIES` / `RECRUITEE_COMPANIES` /
    `TEAMTAILOR_HOSTS` / `INHIRE_TENANTS` / `PANDAPE_COMPANIES`: comma-separated
    board/company tokens overriding the curated, live-validated defaults in
    `src/scrapers/*.ts` (public APIs/feeds, no key). Greenhouse accepts plain
    tokens or board URLs. SmartRecruiters identifiers are case-sensitive (e.g.
    `Ubisoft2`); Teamtailor takes full career-site hosts (or bare slugs). Hacker
    News (`hackerNews`) reads the latest "Who is hiring" thread via
    Algolia/Firebase and needs no configuration. Workable, Himalayas (optional
    `HIMALAYAS_API_KEY`), Working Nomads, 4 Day Week, Trampos, and Get on Board
    are keyword/feed boards needing no configuration. Not implemented (no
    reliable public API): Catho, Vagas.com.br, APInfo, Revelo, Coodesh, Torre,
    Wellfound, Built In, Y Combinator, and Compleo.
  - `WEB_SEARCH_PROVIDER=brave|tavily|custom`, `WEB_SEARCH_API_KEY`,
    `BRAVE_SEARCH_API_KEY`, `TAVILY_API_KEY`.
  - `WEB_SEARCH_URL_TEMPLATE`: custom indexed-search URL containing `{query}` or
    `{q}`; e.g. `https://search.example.com/api?q={query}`. JSON results or HTML
    links are parsed.
  - Web-search queries target Greenhouse, Lever, Ashby, careers/jobs pages,
    recruiting/hiring pages, and contact-email exposure when a search provider
    is configured.
  - `SQS_WAIT_TIME_SECONDS`, `SQS_MAX_MESSAGES`, `SQS_VISIBILITY_TIMEOUT`,
    `SQS_MAX_RECEIVE_COUNT`.
  - `MIN_SEND_DELAY_MS`, `MAX_SEND_DELAY_MS`, `SMTP_HOST`, `SMTP_PORT`,
    `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM`, `SMTP_FROM_NAME`, `SMTP_AUTH`,
    `SMTP_SECURE`, `SMTP_REQUIRE_TLS`, `APPROVAL_TIMEOUT_MINUTES`.
  - `MAX_AGE_DAYS`, `MAX_JOBS_PER_RUN`, `MIN_MATCH_SCORE`, `DAILY_CRON`,
    `DB_PATH`, `CV_MD_PATH`, `CV_PDF_PATH`.
- **Docker Compose production**
  - `/app/data`, `/app/db`, restart policy, env passthrough.
  - `${HOME}/.aws:/root/.aws:ro` optional local AWS shared-credentials mount.
  - No secrets in image or compose file; `.env` supplies runtime values.
- **AWS Default Credential Provider Chain**
  - Environment credentials, shared `~/.aws/credentials` + `~/.aws/config`,
    `AWS_PROFILE`, SSO/credential processes, web identity, ECS/EKS credentials,
    **EC2 instance role + IMDSv2**, etc., according to AWS SDK v3.
  - **No manual AWS `credentials`**. No `AWS_ACCESS_KEY_ID` /
    `AWS_SECRET_ACCESS_KEY` needed for EC2.
  - `AWS_REGION`, optional `AWS_PROFILE`, `SQS_QUEUE_URL`, `SQS_DLQ_URL`;
    Bedrock uses `BEDROCK_MODEL_ID`.

---

## LLM providers

`src/services/llm/LLMFactory.ts` implements `LLMProvider`:

```ts
export interface LLMProvider {
  chatCompletion(messages, options?): Promise<string>;
  generateStructuredJSON<T>(messages, schema?, options?): Promise<T>;
}
```

Set `LLM_PROVIDER` to one of:

### `openrouter`

```env
LLM_PROVIDER=openrouter
OPENROUTER_API_KEY=sk-or-...
OPENROUTER_MODEL=openai/gpt-4o-mini
```

### `groq`

```env
LLM_PROVIDER=groq
GROQ_API_KEY=gsk_...
GROQ_MODEL=llama-3.3-70b-versatile
```

### `ollama`

```env
LLM_PROVIDER=ollama
OLLAMA_BASE_URL=http://localhost:11434
OLLAMA_MODEL=llama3.1
```

For Docker Compose, `OLLAMA_BASE_URL=http://host.docker.internal:11434` on
Docker Desktop, or an internal service name on a shared Docker network. Native
Windows/macOS/Linux local runs usually use `http://localhost:11434`.

### `amazon-bedrock`

```env
LLM_PROVIDER=amazon-bedrock
AWS_REGION=us-east-1
BEDROCK_MODEL_ID=anthropic.claude-3-5-sonnet-20241022-v2:0
```

AWS Bedrock credentials are inherited automatically. No `credentials` object is
passed. Enable model access in the AWS account/region and verify whether your
model requires an inference profile ARN. IAM must allow the actual
foundation-model or inference-profile resource you use.

---

## Minimal IAM Role policy (SQS + Bedrock)

Replace `REGION`, `ACCOUNT_ID`, queue names, `MODEL_ID`, and optional
`INFERENCE_PROFILE_ID`. Keep only the Bedrock section if `LLM_PROVIDER` is not
`amazon-bedrock`. This policy includes `sqs:PurgeQueue` on the main queue only
(used by `/delete`); it intentionally does not include `sqs:DeleteQueue`,
`sqs:CreateQueue`, `bedrock:CreateModel`, `iam:*`, or unrelated access.

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "FindJobVdanvielMainQueue",
      "Effect": "Allow",
      "Action": [
        "sqs:SendMessage",
        "sqs:ReceiveMessage",
        "sqs:DeleteMessage",
        "sqs:ChangeMessageVisibility",
        "sqs:GetQueueAttributes",
        "sqs:GetQueueUrl",
        "sqs:PurgeQueue"
      ],
      "Resource": "arn:aws:sqs:REGION:ACCOUNT_ID:find-job-vdanviel"
    },
    {
      "Sid": "FindJobVdanvielDeadLetterQueue",
      "Effect": "Allow",
      "Action": [
        "sqs:SendMessage",
        "sqs:GetQueueAttributes",
        "sqs:GetQueueUrl"
      ],
      "Resource": "arn:aws:sqs:REGION:ACCOUNT_ID:find-job-vdanviel-dlq"
    },
    {
      "Sid": "FindJobVdanvielBedrockConverse",
      "Effect": "Allow",
      "Action": [
        "bedrock:InvokeModel"
      ],
      "Resource": [
        "arn:aws:bedrock:REGION::foundation-model/MODEL_ID",
        "arn:aws:bedrock:REGION:ACCOUNT_ID:inference-profile/INFERENCE_PROFILE_ID"
      ]
    }
  ]
}
```

If `INFERENCE_PROFILE_ID` is unused, remove the inference-profile resource.
Cross-region inference profiles may also require `bedrock:InvokeModel` access on
underlying foundation-model resources in regions selected by the profile; check
AWS docs for your model. Attach the policy to the **EC2 instance role** in
production, or to the role/profile used locally.

SQS redrive can move failed messages to DLQ automatically after
`maxReceiveCount`. The app can also explicitly send poison messages to
`SQS_DLQ_URL`; in that case `sqs:SendMessage` on DLQ is required.

---

## Local AWS setup

```bash
# Official AWS CLI v2, authenticated machine recommended.
aws configure
# Or: aws configure sso
aws sts get-caller-identity

# Check region/profile
aws configure get region
aws configure list-profiles

export AWS_REGION=us-east-1
# Optional:
export AWS_PROFILE=find-job-vdanviel
```

Credentials conventionally live in:

```text
~/.aws/credentials
~/.aws/config
```

Do **not** put keys in `.env`, source code, commits, Docker images, or compose
files. The Docker Compose file mounts:

```yaml
- ${HOME}/.aws:/root/.aws:ro
```

This is optional for local development; remove it when using EC2 instance roles,
ECS/EKS credentials, web identity, environment credentials, or another provider.
Set `AWS_PROFILE` only if the selected shared profile exists. On Windows
PowerShell, `${HOME}` normally points to your user profile; replace it with
`$HOME/.aws` if needed. `AWS_PROFILE` and `${HOME}/.aws` are not required in
production.

---

## Lightsail / AWS production

### Terraform scaffold

See [terraform/README.md](terraform/README.md) for an optional root module
covering **Lightsail + Docker Compose + SSM hybrid + GitHub Actions deploy**,
SQS + DLQ, least-privilege IAM (IAM user for app, SSM service role, GitHub OIDC
deploy role), and optional Bedrock.

**Key differences from EC2:**

- **Lightsail instance** instead of EC2 — simpler networking, fixed pricing, no
  VPC/subnet management
- **No inbound ports (after setup)** — Lightsail Ubuntu opens 22/80 by default;
  run `terraform/close-default-ports.sh` right after `terraform apply` to close
  them. SSM provides secure management
- **SSM hybrid activation** — manual one-time registration of the Lightsail
  instance as a managed instance (`mi-...`)
- **IAM user for app credentials** — access keys created externally, delivered
  securely to `.env` or secrets manager (no instance profile)
- **GitHub OIDC + SSM deploy** — push to `main` triggers checks + automated
  deploy via SSM `AWS-RunShellScript`

### GitHub Actions deploy workflow

The repo includes `.github/workflows/deploy.yml` for automatic deployment on
push to `main`:

**Required GitHub variables** (Settings → Secrets and variables → Actions →
Variables):

| Variable              | Value                                  | Source                                      |
| --------------------- | -------------------------------------- | ------------------------------------------- |
| `AWS_REGION`          | e.g., `us-east-1`                      | Terraform output `aws_region`               |
| `AWS_DEPLOY_ROLE_ARN` | `arn:aws:iam::...:role/...`            | Terraform output `github_deploy_role_arn`   |
| `SSM_INSTANCE_ID`     | `mi-...`                               | SSM Fleet Manager after hybrid registration |
| `APP_DIR`             | e.g., `/home/ubuntu/find-job-vdanviel` | Your app directory on the instance          |

**Workflow steps:**

1. **Checks job** (runs on every push to `main`):
   - `deno fmt --check`
   - `deno check src/main.ts`
   - `deno test`
   - `deno lint`
   - `docker build` (no push)
2. **Deploy job** (runs after checks pass):
   - Assumes `AWS_DEPLOY_ROLE_ARN` via GitHub OIDC
   - Sends SSM command to `SSM_INSTANCE_ID`:
     `cd $APP_DIR && git pull --ff-only origin main && docker compose up -d --build --remove-orphans`
   - Waits for completion and prints output

### SSM hybrid activation (one-time manual step)

After `terraform apply`:

1. Get the activation code (sensitive, not in Terraform outputs):
   ```bash
   aws ssm describe-activations --activation-ids $(terraform -chdir=terraform output -raw ssm_activation_id) --query 'ActivationList[0].ActivationCode' --output text
   ```
2. On the Lightsail instance (via Lightsail browser SSH), register with SSM:
   ```bash
   sudo amazon-ssm-agent -register -code <ACTIVATION_CODE> -id $(terraform -chdir=terraform output -raw ssm_activation_id) -region $(terraform -chdir=terraform output -raw aws_region)
   sudo systemctl restart snap.amazon-ssm-agent.amazon-ssm-agent
   ```
3. Verify in AWS Console → Systems Manager → Fleet Manager → Managed instances.
   Note the `mi-...` instance ID for `SSM_INSTANCE_ID` GitHub variable.

### App AWS credentials

The app uses an **IAM user** (output `iam_user_name`) with an inline
least-privilege policy for SQS + optional Bedrock. **No access key is created in
Terraform.** Create access keys externally (AWS Console, CLI, or admin process)
and deliver them securely to the Lightsail instance (e.g., `.env` file, AWS
Secrets Manager, or shared `~/.aws/credentials`). The app uses the AWS SDK v3
default credential chain.

### Lightsail instance setup

1. Clone your app repo on the instance:
   ```bash
   git clone <your-app-repo-url> find-job-vdanviel
   cd find-job-vdanviel
   cp .env.example .env
   mkdir -p data db
   ```
2. Merge `app_env` output into `.env` (non-secret values only), then add
   secrets:
   - AWS access keys for the IAM user
   - Telegram: `TELEGRAM_BOT_TOKEN` (chats are discovered via `/start`)
   - SMTP: `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, etc.
   - LLM provider keys (unless using Bedrock from `app_env`)
3. Run: `docker compose up -d`

The application reads `AWS_REGION`; explicit `AWS_REGION` should match your
queue/Bedrock region.

---

## SQS queues

Create a main queue + DLQ. Suggested names `find-job-vdanviel` /
`find-job-vdanviel-dlq`. Standard queues are enough; FIFO names end in `.fifo`.
Attach redrive policy on the main queue with `deadLetterTargetArn` pointing to
DLQ and `maxReceiveCount` matching `SQS_MAX_RECEIVE_COUNT` (default `3`).

```env
AWS_REGION=us-east-1
SQS_QUEUE_URL=https://sqs.us-east-1.amazonaws.com/123456789012/find-job-vdanviel
SQS_DLQ_URL=https://sqs.us-east-1.amazonaws.com/123456789012/find-job-vdanviel-dlq
SQS_VISIBILITY_TIMEOUT=600
SQS_WAIT_TIME_SECONDS=20
SQS_MAX_MESSAGES=1
```

Set SQS `VisibilityTimeout` on the queue at least as long as maximum SMTP send +
rate-limit delay + processing time, or the app calls `ChangeMessageVisibility`.
Because `SMTPMailer` applies random delays, `SQS_VISIBILITY_TIMEOUT=600` is a
conservative starting point. Keep `MAX_EMAILS_PER_DAY` aligned with your actual
SMTP provider quota and send policy.

### Message shape

```json
{
  "type": "job_application",
  "id": "sha256-application-id",
  "jobId": "sha256-job-id",
  "job": {
    "id": "sha256-job-id",
    "source": "gupy",
    "title": "Senior Backend Developer",
    "company": "Company",
    "description": "...",
    "url": "https://example.com/jobs/1",
    "applyUrl": "https://example.com/jobs/1",
    "location": "Remote",
    "country": "Brazil",
    "remote": true,
    "language": "en",
    "contactEmail": "hr@company.com"
  },
  "contactEmail": "hr@company.com",
  "recipientEmail": "hr@company.com",
  "subject": "Application - Senior Backend Developer at Company",
  "coverLetter": "...personalized letter in job language...",
  "coverLetterLanguage": "English",
  "jobLanguage": "en",
  "matchScore": 88,
  "matchReasons": ["..."],
  "createdAt": "2026-12-07T12:00:00.000Z"
}
```

---

## Generic SMTP

Set `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM`,
`SMTP_FROM_NAME`, `SMTP_AUTH`, `SMTP_SECURE`, `SMTP_REQUIRE_TLS` as required by
your provider. `SMTP_FROM` falls back to `SMTP_USER`. With `SMTP_AUTH=false`,
`SMTP_USER` / `SMTP_PASS` can be omitted for permitted unauthenticated relays.
`SMTP_FROM` (or `SMTP_USER`) is still needed as sender.

- Port `465`: implicit TLS; auto `secure=true`.
- Port `587`: STARTTLS; auto `requireTLS=true`, `secure=false`.
- Other provider ports are supported; explicitly set `SMTP_SECURE` and/or
  `SMTP_REQUIRE_TLS` when your provider requires them.
- Any SMTP provider is supported; Gmail is only an example, not a hard-coded
  transport requirement.

### Gmail free SMTP + App Password example

1. Sign in to a Google/Gmail account you control.
2. Enable **2-Step Verification**.
3. Create a Google **App Password** for Mail (not an API key, OAuth token, or
   normal password). Copy it. You can paste it with spaces; when `SMTP_HOST` is
   `smtp.gmail.com`, this app removes whitespace from `SMTP_PASS`.
4. Configure:
   ```env
   SMTP_HOST=smtp.gmail.com
   SMTP_PORT=465
   SMTP_USER=you@gmail.com
   SMTP_PASS=xxxxxxxxxxxxxxxx
   SMTP_FROM=you@gmail.com
   SMTP_FROM_NAME=Your Name or Product Name
   MAX_EMAILS_PER_DAY=40
   ```
   Use `SMTP_PORT=587` for STARTTLS instead of `465` if desired.
5. Verify Gmail allows app passwords for your account. Organization accounts may
   disable app passwords; ask your administrator or use a different authorized
   SMTP strategy.
6. Keep actual daily sending at/below Gmail's current account limit.
   `MAX_EMAILS_PER_DAY=40` is conservative, not a guarantee; Google's
   documented/current quota for your account wins.
7. The CV is attached per job language: Portuguese-language jobs get
   `data/cv/CV_PTBR.pdf` with a cover letter in (Brazilian) Portuguese; every
   other job gets `data/cv/CV_EN.pdf` with an English cover letter. The
   recipient-facing filename is always `cv.pdf`. If the preferred file is
   missing, the other variant (then legacy `data/cv.pdf`) is used instead.
   `data/cv.md` remains the source for profile/scoring; it need not match either
   PDF byte-for-byte but should reflect accurate facts.
8. Randomized pacing + local daily cap are implemented, but no software can
   override SMTP provider anti-spam rules. Send only relevant, personalized,
   legitimate applications.

---

## Telegram

1. Create a bot with BotFather; copy `TELEGRAM_BOT_TOKEN`.
2. Send `/start` (or any message) to the bot from each chat that should receive
   app-initiated notifications and approval requests. Every chat that talks to
   the bot is registered in `telegram_chats`; use `/id` to see its chat id.
   Group ids can be negative. Incoming messages are not restricted.
3. Notifications and approval requests are broadcast to all registered chats;
   command responses are sent to the chat where each command was sent. Chats
   recorded only before this feature was enabled cannot be recovered
   automatically. With no registered chats, the bot starts normally and
   notifications are skipped until someone sends `/start`.
4. `REQUIRE_TELEGRAM_APPROVAL=false`: jobs with a public contact email are sent
   automatically after SQS processing. `REQUIRE_TELEGRAM_APPROVAL=true`: each
   email waits for **✅ Aprovar e enviar**, **✏️ Editar** or **❌ Rejeitar**;
   timeout means no send. **Editar** receives replacement plain-text for
   `coverLetter`, preserves its formatting, redisplays the full letter, and
   requires a new explicit approval. Only the body is editable; subject,
   recipient, job, language and attachment are unchanged. The actual edited body
   is sent and recorded. The approval timeout is not reset while editing.
   `APPROVAL_TIMEOUT_MINUTES=60`.
5. Commands are registered in `src/bot/telegram.ts`; no webhook is required. The
   bot uses long polling.
6. Recommended production setting: `REQUIRE_TELEGRAM_APPROVAL=true` for initial
   testing and periodic review.
7. `/refresh` force-rebuilds `data/cv.md` from the PDF at `CV_PDF_PATH` and
   replies with the conversion status and current profile. The profile is
   force-reloaded (cache bypassed) only when the conversion reports `converted`;
   otherwise it is reloaded normally from the existing `data/cv.md`. If the PDF
   is missing/not a file, has no extractable text, or extraction fails, existing
   `data/cv.md` is kept and the reply includes a warning. See the `data/cv.md`,
   `data/cv.pdf` section below for statuses.
8. `/positions` lists the most recent jobs first (bare: your profile, or a term
   such as `/positions financeiro`; `postedAt` descending, undated jobs last,
   match score breaks ties) without the `MIN_MATCH_SCORE` filter, paged 5 at a
   time. It skips contact enrichment, records nothing as seen, and caps
   evaluations at `POSITIONS_LIMIT` (50) most recent jobs.

---

## `data/cv.md`, `data/cv.pdf`, `data/cv/*.pdf`

- `data/cv.md`: structured Markdown template; replace placeholders. Relevant
  sections are `Target Positions`, `Seniority`, `Stack & Skills`, `Languages`,
  `Preferred Locations`, `Professional Summary`, `Experience`, `Projects`,
  `Education`, `Certifications`, `Additional Preferences`. If this output file
  is missing or blank at startup and `CV_PDF_PATH` points to a PDF, extractable
  PDF text is written here as Markdown, structured by `data/cv-pattern.md` when
  that pattern exists. Auto-generated output needs human review and may need
  section headings, layout cleanup, or corrections.
- `data/cv.md` is the default `CV_MD_PATH`; `data/cv.pdf` is the default
  `CV_PDF_PATH`. At startup, conversion runs before profile extraction only when
  the output Markdown file is absent/empty; existing non-empty Markdown is never
  overwritten. Telegram `/refresh` instead **force-rebuilds** `data/cv.md` from
  the PDF from scratch (overwrites any existing Markdown) and replies with the
  conversion status plus the extracted profile. The profile is reloaded from the
  resulting Markdown, bypassing the SHA-256 cache only when the conversion
  reports `converted`; otherwise the existing Markdown is kept and the cache is
  honored. It uses local PDF text extraction; no OCR is included,
  image-only/scanned PDFs need OCR or manually supplied Markdown. PDF layout,
  columns, tables, images, and formatting are not guaranteed to match.
- `/refresh` reports one of these statuses: `converted` (Markdown rebuilt),
  `pdf_missing` / `pdf_not_file` (PDF at `CV_PDF_PATH` does not exist or is not
  a file), `no_text` (no extractable text), or `failed` (extraction error). On
  `pdf_missing`, `pdf_not_file`, `no_text`, and `failed`, existing `data/cv.md`
  is kept and the reply includes a warning; the profile is reloaded from that
  existing Markdown.
- Do not claim skills, employment, seniority, language proficiency, education,
  or results you cannot support. The LLM is instructed not to invent facts, but
  output still needs human review.
- `data/cv.pdf` (`CV_PDF_PATH`): legacy single PDF. It supplies startup
  PDF→Markdown extraction only when the output Markdown file is missing or
  blank, is the source for `/refresh`'s forced rebuild, and is the last-resort
  email attachment fallback. No placeholder invalid PDF is shipped.
- `data/cv/CV_PTBR.pdf` (`CV_PDF_PATH_PTBR`) and `data/cv/CV_EN.pdf`
  (`CV_PDF_PATH_EN`): per-language CVs attached to application emails, selected
  by the detected job language in `SMTPMailer` — Portuguese jobs → PTBR,
  everything else (including `unknown`, es, fr, de) → EN. The cover letter
  follows the same rule (Brazilian Portuguese vs English; subject `Candidatura…`
  vs `Application…`). If the preferred variant file is missing, the other
  variant is attached; if neither exists, the legacy `data/cv.pdf` is tried
  before `MissingCVAttachmentError` is thrown. PDFs need not match the generated
  Markdown byte-for-byte, but all CV files should reflect accurate facts.
- Docker Compose bind-mounts `./data` to `/app/data`; named volume `app_db`
  persists `/app/db`.
- If CV watching misses a replacement generated by atomic rename, `/refresh`
  rebuilds `data/cv.md` from the PDF and reloads the profile, bypassing the
  SHA-256 cache only when the conversion reports `converted`. The write triggers
  the CV watcher, but its reload is suppressed for ~5s to avoid a second LLM
  extraction and Telegram notification. Updates are debounced.

---

## Run locally with Deno 2.x

```bash
cp .env.example .env
# Edit .env; edit data/cv.md; add data/cv.pdf.
mkdir -p data db

# Verify Deno 2.x
deno --version

# Explicit permissions; no `-A`.
deno task dev      # watch mode
deno task start    # production mode
```

`deno.json` tasks include explicit `--allow-read`, `--allow-write`,
`--allow-env`, `--allow-net`, `--allow-ffi`, `--allow-sys`, and
`--unstable-cron` where needed. No `.env` file is read by application code if
environment variables are injected externally; when `.env` exists it is loaded
without overwriting existing process environment variables. `docker compose`
also passes environment.

Validation:

```bash
deno fmt
deno check src/main.ts
deno test --allow-read --allow-write --allow-env --allow-net --allow-ffi --allow-sys tests/
deno lint
docker compose config
```

---

## Docker Compose on AWS / local

```bash
cp .env.example .env
# Fill secrets + queue + LLM + SMTP + Telegram.
# Put data/cv.md and data/cv.pdf.
docker compose build
docker compose up -d
docker compose logs -f
```

Relevant `.env` minimum:

```env
AWS_REGION=us-east-1
SQS_QUEUE_URL=https://sqs.us-east-1.amazonaws.com/123456789012/find-job-vdanviel
SQS_DLQ_URL=https://sqs.us-east-1.amazonaws.com/123456789012/find-job-vdanviel-dlq
TELEGRAM_BOT_TOKEN=
SMTP_HOST=
SMTP_PORT=465
SMTP_USER=
SMTP_PASS=
SMTP_FROM=
LLM_PROVIDER=openrouter
OPENROUTER_API_KEY=
```

Provider-specific model keys are listed in `.env.example`. `.env.example`
contains placeholders only; real `.env`, PDF resume, SQLite DB, cloud
credentials and App Passwords must never be committed.

Compose services:

```yaml
volumes:
  - ./data:/app/data
  - app_db:/app/db
  - ${HOME}/.aws:/root/.aws:ro # optional local; remove if unused
```

Stop:

```bash
docker compose down          # keep app_db named volume
# docker compose down -v     # destructive: deletes app_db; confirm backups
```

`Dockerfile` uses `denoland/deno:2`, caches `src`, creates `/app/data` +
`/app/db`, and runs `deno task start`. Build `.dockerignore` excludes `.env`,
real PDF, local DB, `node_modules`, `.git`, `PROMPT`, temporary files.
Persistent SQLite should be on local/block storage appropriate for SQLite WAL,
not a multi-writer shared network filesystem. Run **one consumer instance per
queue/application id** unless you add distributed locking; local SQLite
idempotency is per container volume, not a cluster-wide lock.

---

## Architecture

```text
src/
  main.ts                         startup, watcher, SQS, Telegram, cron, shutdown
  config/env.ts                   env loading/defaults; no AWS credentials
  db/database.ts                  SQLite schema + helpers + retention
  bot/telegram.ts                 grammy bot + commands + natural language + approvals
  jobs/dailyRoutine.ts            search/scoring/contact/cover-letter/SQS + matching search
  workers/sqsConsumer.ts          SQS consumer + retry/DLQ + idempotency + status
  services/
    profile/ProfileExtractor.ts   CV parsing/profile schema + cache + watcher prep
    profile/CvPdfToMarkdown.ts    PDF→Markdown: startup fallback + `/refresh` forced rebuild
    llm/
      LLMProvider.ts
      LLMFactory.ts
      providers/OpenRouterProvider.ts
      providers/GroqProvider.ts
      providers/OllamaProvider.ts
      providers/BedrockProvider.ts
    queue/SQSService.ts
    mailer/SMTPMailer.ts
  scrapers/                       modular connectors + contact extraction + aggregation
```

### Cover letter SQS payload

Producer includes job metadata, match score/reasons, verified-public (not
legally verified) contact, recipient, localized subject, cover letter, detected
`jobLanguage`, `coverLetterLanguage`, timestamps. The letter language is
normalized producer-side to Portuguese only for Portuguese openings (English
otherwise). Consumer reads no external CV over network; the mailer attaches the
local per-language CV (`data/cv/CV_PTBR.pdf` or `data/cv/CV_EN.pdf`, derived
from `jobLanguage`/`coverLetterLanguage`, with legacy `data/cv.pdf` as final
fallback) as `cv.pdf`. Consumer checks duplicate `sent_emails` before sending.
Gmail `Message-Id` is recorded when returned.

---

## Retention / privacy

- `seen_jobs` older than one month (`viewed_at`) are deleted;
  `pruneOldSeenJobs(1)`.
- `sent_emails` idempotency history is retained unless your privacy policy says
  otherwise; it contains recipient/job/subject/cover letter metadata. Consider
  adding retention for `sent_emails`, `applications`, `profile_cache`, and SQS
  DLQ in a regulated deployment.
- DB volume may contain profile summary, job descriptions, contacts, generated
  letters; protect backups and disk encryption.
- Recipient contacts are only those extracted from public job material or
  metadata; contact extraction does not imply consent. Apply your jurisdiction's
  spam/privacy requirements (including opt-out, sender identification, data
  protection).
- Secrets stay in environment/secret manager, not SQLite/logs/commits.

---

## Notes on scraper reliability

Public job sites/APIs change, block automation, rate-limit, require
authentication, or disallow scraping. Connectors are isolated and return no
jobs/log warnings rather than failing the entire run. **Implemented does not
mean a particular external source currently returns data.** Without live network
access and valid source permissions, live source verification is not claimed.
Kenoby/Feedz need explicit public board slugs/URLs. Web search needs a
configured provider. GitHub search can use optional `GITHUB_TOKEN`. Search terms
are derived from CV; query-specific runtime terms can narrow results. Results
are scored separately before application; scraper relevance alone is not proof
of match.
