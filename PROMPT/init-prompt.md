Create the complete `find-job-vdanviel` project in Deno 2.x (native TypeScript),
white-label architecture, ready for production and deployment via Docker Compose
on AWS.

## Objective and Concept White-Label

An autonomous job search and application submission agent integrated with
Telegram, completely candidate-agnostic (white-label):

- Upon startup (and whenever the file is updated), it reads the resume in
  `data/cv.md` and uses the configured LLM to automatically extract the
  candidate's profile (target positions, seniority, stack/skills, languages,
  preferred locations, and professional summary).

- Responds on demand on Telegram (commands and natural language) searching for
  compatible jobs in Brazil and abroad.

- Runs a scheduled daily routine (`Deno.cron`) that searches for new job
  openings, evaluates adherence to `data/cv.md`, extracts public emails from
  recruiters/companies when available, generates a personalized cover letter in
  the language of the job opening with the LLM, and publishes the applications
  to the **AWS SQS** queue.

- A worker consuming the **AWS SQS** queue processes submissions via **free
  Gmail SMTP** (App Password) with rate limiting, idempotency control in the
  local database, `data/cv.pdf` attachment, and notification/approval via
  Telegram.

- All AWS clients use the **Default Credential Provider Chain** of the AWS SDK
  v3 (`new SQSClient({ region: env.AWS_REGION })`), without manually passing the
  `credentials` object.

- In `docker-compose.yml`, configure the optional mount of
  `${HOME}/.aws:/root/.aws:ro` for local development and maintain transparent
  support for EC2/AWS IMDSv2 in production.

### Stack and Infrastructure

- **Runtime:** Deno 2.x (`deno.json` with tasks `dev`, `start` and explicit
  permissions).

- **Local Persistence (State & Deduplication):** Native SQLite (`node:sqlite` or
  `@db/sqlite`) persisted in a Docker volume (`/app/db`) for history of viewed
  jobs, cache of profile extracted from CV and idempotency logs of sent emails
  (all history of viewed jobs older than 1 month should be deleted, create a
  routine).

- **Queues (AWS SQS):** `@aws-sdk/client-sqs` (`npm:@aws-sdk/client-sqs`)
  configured via `.env` with only `AWS_REGION`, `SQS_QUEUE_URL`, and
  `SQS_DLQ_URL`. Implement both the producer and consumer workers with long
  polling, visibility timeout, and delete message after sending.

- **LLM (Factory Architecture):** Create `src/services/llm/LLMFactory.ts`
  implementing a common interface `LLMProvider` (`chatCompletion`,
  `generateStructuredJSON`) instantiated via `LLM_PROVIDER` in the `.env` file
  with full support for the following providers:

- `openrouter` (`OPENROUTER_API_KEY`, `OPENROUTER_MODEL`)
- `groq` (`GROQ_API_KEY`, `GROQ_MODEL`)
- `ollama` (`OLLAMA_BASE_URL`, `OLLAMA_MODEL`)
- `amazon-bedrock` (`@aws-sdk/client-bedrock-runtime` with `BEDROCK_MODEL_ID`,
  inheriting credentials automatically via Default Credential Provider Chain +
  `AWS_REGION`)
- **Email (Gmail)** Free SMTP):** `nodemailer` (`npm:nodemailer`) pre-configured
  for `smtp.gmail.com` (port 465/587) using `GMAIL_USER` and
  `GMAIL_APP_PASSWORD`, respecting Gmail's daily secure limits
  (`MAX_EMAILS_PER_DAY=40` and random delay between sends), attaching
  `data/cv.pdf`.

- **Telegram:** `grammy` (`npm:grammy`) accepting incoming messages from any
  chat; every chat that sends `/start` or any message is registered and receives
  app-initiated notifications and approvals, supporting commands and free
  conversation.

### Job Sources (Brazil + Abroad)

Implement modular connectors in `src/scrapers/` based on keywords/languages
​​dynamically extracted from `data/cv.md`:

1. **Brazil:**

- `gupy.ts`: Gupy's public search API (`portal.api.gupy.io/api/v1/jobs`).
- `inhire.ts`: Structured search for jobs hosted on Inhire (`inhire.app`).
- `solides.ts`: Public search on the Sólides Vagas job portal
  (`vagas.solides.com.br` / Public listing API).
- `kenoby.ts` / `feedz.ts`: Structured search on Kenoby/Feedz's public job
  pages.
- `programathor.ts`: Parser of the public listing of technology jobs from
  ProgramaThor (`programathor.com.br/jobs`).
- `geekhunter.ts`: Parser/search of open public jobs on GeekHunter
  (`geekhunter.com.br/vagas`).
- `githubBrasil.ts`: Search via GitHub REST API (`/search/issues`) in open
  issues of Brazilian job repositories (`backend-br/vagas`, `frontend-br/vagas`,
  `react-brasil/vagas`, `phpdevbr/vagas`, `qa-brasil/vagas`,
  `androiddevbr/vagas`) — an excellent source because many jobs on GitHub
  include the **direct email of the recruiter/tech lead** in the issue body.
- `infojobsBr.ts` / `cathoPublic.ts`: Indexed/RSS public search filtering recent
  job openings in Brazil with description and direct link.

2. **International / Global Remote:**

- `remotive.ts`: Free public API from Remotive
  (`https://remotive.com/api/remote-jobs`).
- `arbeitnow.ts`: Free public API from Arbeitnow
  (`https://www.arbeitnow.com/api/job-board-api`).
- `jobicy.ts`: Free public API from Jobicy
  (`https://jobicy.com/api/v2/remote-jobs`).
- `remoteok.ts`: Public API from RemoteOK (`https://remoteok.com/api`).
- `weworkremotely.ts`: Parser of the public RSS feeds from We Work Remotely
  (`https://weworkremotely.com/remote-jobs.rss`).

- `webSearch.ts`: Configurable indexed web search (Greenhouse, Lever, Ashby, and
  careers pages that expose contact email).

3. **Contact Extractor:** Intelligent parser that scans the job description and
   metadata for valid recruitment/HR emails (filtering `noreply@`, `no-reply@`,
   `support@`, etc.).

### Expected Folder Structure

- `deno.json`
- `Dockerfile` and `docker-compose.yml` (with volumes for `/app/data`, `/app/db`
  and optional read-only mount `~/.aws`)
- `.env.example` (containing only `AWS_REGION`, optional `AWS_PROFILE`,
  `SQS_QUEUE_URL`, `SQS_DLQ_URL`, Telegram, Gmail SMTP and `LLM_PROVIDER`)
- `data/cv.md` (structured template) and `data/cv.pdf` support
- `src/main.ts`
- `src/config/env.ts`
- `src/db/database.ts`
- `src/services/profile/ProfileExtractor.ts`
- `src/services/llm/` (`LLMProvider.ts`, `LLMFactory.ts`,
  `providers/OpenRouterProvider.ts`, `providers/GroqProvider.ts`,
  `providers/OllamaProvider.ts`, `providers/BedrockProvider.ts`)
- `src/scrapers/` (`types.ts`, `gupy.ts`, `inhire.ts`, `remotive.ts`,
  `arbeitnow.ts`, `jobicy.ts`, `remoteok.ts`, `weworkremotely.ts`,
  `webSearch.ts`, `contactExtractor.ts`, `ScraperManager.ts`)
- `src/services/queue/SQSService.ts`
- `src/services/mailer/GmailMailer.ts`
- `src/bot/telegram.ts`
- `src/jobs/dailyRoutine.ts`
- `README.md` (including the minimal IAM Role JSON policy for SQS + Bedrock,
  local `aws configure` setup, Gmail App Password, and Docker Compose
  deployment)
