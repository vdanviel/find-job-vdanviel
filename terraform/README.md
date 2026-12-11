# Terraform AWS scaffold — Lightsail + SSM + GitHub Actions

## Prerequisites

- **Terraform** `~> 1.17.0` (verified current CLI **1.17.3**; matching
  constraint `~> 1.17.0`). Current AWS provider **v6.x** (`hashicorp/aws`,
  constraint `~> 6.0`; **v6.75.0** verified when scaffolded). Commit
  `.terraform.lock.hcl` after `terraform init`; `.terraform.lock.hcl` pins
  selected versions/checksums. `.terraform/`, local state, tfvars, plans, and
  crash logs must not be committed.
- **AWS caller** for Terraform with permissions to read account/partition
  information, create/read/update/delete/import/tag the resources above, manage
  SQS queues + redrive + attributes, create/manage IAM users + inline policies,
  IAM roles + policies + attachments, IAM OIDC provider, Lightsail instance +
  closing its default public ports (via AWS CLI outside Terraform), key pairs,
  SSM activation, and **`iam:PassRole`** for the SSM hybrid service role to the
  activation. `terraform plan` needs corresponding read permissions; apply needs
  mutation permissions; destroy needs deletion permissions. Use
  organization-approved least privilege; **no `iam:*`, no static AWS access keys
  in configuration, no secrets in tfvars, user_data, outputs, logs, or
  commits.** Credentials normally come from `AWS_PROFILE`, AWS SSO, environment
  credentials, OIDC/assumed role, `~/.aws`, or an admin-approved provider chain.
- **Lightsail availability zone** in the target region (e.g., `us-east-1a`). No
  VPC/subnet is created. Lightsail manages its own networking; outbound internet
  is always available. **Lightsail Ubuntu blueprints open TCP 22 + TCP 80 to
  `0.0.0.0/0` by default** — run `./close-default-ports.sh` immediately after
  `terraform apply` to close them (see below).
- **Existing Lightsail key pair** (optional). Provide `key_pair_name` only if
  you plan to use Lightsail browser SSH **before** closing ports; **no inbound
  SSH rule is created by this module**, and `close-default-ports.sh` closes TCP
  22 (which also disables the console SSH client — this module manages the
  instance via SSM).
- **GitHub repository** in `owner/repo` format for OIDC trust. The deploy
  workflow trusts `repo:OWNER/REPO:ref:refs/heads/main` (configurable via
  `github_deploy_branch`).
- **Optional Bedrock.** Verify Bedrock is available in `region`, exact
  `bedrock_model_id`, whether a **system/application inference profile** or
  cross-region inference profile is required, profile + underlying
  foundation-model ARNs, and separate **model access / AWS Marketplace /
  Anthropic First Time Use** as required. Enable separately in AWS;
  `enable_bedrock` only adds `bedrock:InvokeModel`. Default derivation when
  `bedrock_resource_arns = []` is the regional
  `arn:PARTITION:bedrock:REGION::foundation-model/BEDROCK_MODEL_ID`. Set
  `bedrock_resource_arns` explicitly for inference profiles; include verified
  `inference-profile/PROFILE_ID` **and every required underlying
  foundation-model ARN in every region selected by the profile**. No
  `InvokeModelWithResponseStream`, `bedrock:CreateModel`, provisioned
  throughput, or model creation is added. Cross-region profiles can require
  `arn:aws:bedrock:*::foundation-model/...` or other documented regional
  resources; verify current AWS docs. No model availability or access is
  claimed.

### Created app instance policy

Allow on main queue `find-job-vdanviel` (or `name_prefix`): `sqs:SendMessage`,
`sqs:ReceiveMessage`, `sqs:DeleteMessage`, `sqs:ChangeMessageVisibility`,
`sqs:GetQueueAttributes`, `sqs:GetQueueUrl`, `sqs:PurgeQueue` (main queue only,
used by the Telegram `/delete` command). Allow on DLQ
`find-job-vdanviel-dlq` (or `name_prefix-dlq`): `sqs:SendMessage`,
`sqs:GetQueueAttributes`, `sqs:GetQueueUrl`. No `sqs:CreateQueue`,
`sqs:DeleteQueue`, `iam:*`, `bedrock:CreateModel`, or unrelated access. Optional Bedrock adds `bedrock:InvokeModel` on
`local.bedrock_policy_resource_arns`. **SQS SSE-SQS requires no extra app KMS
grants.** Other secrets must come from app env, secrets manager, or external
secure delivery; no app runtime secrets are injected by this module.

### Close default firewall ports — run immediately after `terraform apply`

Lightsail opens **TCP 22 and TCP 80 to all IPs** on Ubuntu blueprints, and the
Terraform provider cannot express "zero open ports" (`port_info` requires at
least one block). Right after `terraform apply`, run:

```bash
cd terraform
./close-default-ports.sh <instance-name> <region>   # defaults: find-job-vdanviel us-east-1
```

The script closes TCP 22 + TCP 80 via
`aws lightsail close-instance-public-ports` and prints any ports still open
(empty table = no inbound). It is idempotent and needs AWS CLI credentials of
the Terraform caller. Re-check manually if the firewall is changed outside
Terraform (drift is not detected by this module).

### SSM Hybrid Activation — Manual Step Required

The `aws_ssm_activation` resource creates an activation code and ID. **The
activation code is sensitive and is not stored in outputs or user_data; the AWS
provider stores it in Terraform state.** Keep state private, encrypted, access
restricted, and never commit it. After `terraform apply`:

1. Retrieve activation values into local shell variables **without printing the
   activation code**:
   ```bash
   ACTIVATION_ID="$(terraform -chdir=terraform output -raw ssm_activation_id)"
   REGION="$(terraform -chdir=terraform output -raw aws_region)"
   ACTIVATION_CODE="$(
     terraform -chdir=terraform state pull \
       | jq -r '.resources[] | select(.type == "aws_ssm_activation" and .name == "hybrid") | .instances[0].attributes.activation_code'
   )"
   ```
   `aws ssm describe-activations` lists activation metadata, not
   `ActivationCode`; its filter form is
   `--filters FilterKey=ActivationIds,FilterValues=<activation-id>`.
2. On the Lightsail instance (via Lightsail browser SSH or console), register
   with SSM. Paste/export the retrieved `ACTIVATION_CODE`, `ACTIVATION_ID`, and
   `REGION` there, or otherwise deliver them securely; do not print secrets to
   shared logs:
   ```bash
   sudo amazon-ssm-agent -register -code <ACTIVATION_CODE> -id <ACTIVATION_ID> -region <REGION>
   sudo systemctl restart snap.amazon-ssm-agent.amazon-ssm-agent
   ```
   If `amazon-ssm-agent` is not on `PATH`, use the snap agent binary, e.g.
   `sudo /snap/amazon-ssm-agent/current/amazon-ssm-agent -register ...`, or the
   snap service-specific restart for your Ubuntu image.
3. Verify in AWS Console → Systems Manager → Fleet Manager → Managed instances.
   The instance will appear as `mi-...` with the name prefix.

**Do not put the activation code in committed files, tfvars, user_data, outputs,
or shared logs.**

### GitHub OIDC Setup

The `aws_iam_openid_connect_provider` creates the GitHub OIDC provider with the
current thumbprint. The deploy role trusts `repo:OWNER/REPO:ref:refs/heads/main`
(from `github_repository` and `github_deploy_branch`). Ensure the repository
exists and the branch name matches.

### GitHub Actions Deploy Workflow

See `.github/workflows/deploy.yml` in the repo root. Required GitHub
**variables** (not secrets):

- `AWS_REGION` — e.g., `us-east-1`
- `AWS_DEPLOY_ROLE_ARN` — from `github_deploy_role_arn` output
- `SSM_INSTANCE_ID` — the managed instance ID (`mi-...`) from SSM Fleet Manager
  after registration
- `APP_DIR` — app directory on the instance (e.g.,
  `/home/ubuntu/find-job-vdanviel`)

The workflow runs on push to `main` (and `workflow_dispatch`), executes checks
(`deno fmt --check`, `deno check`, `deno test`, `deno lint`, `docker build`),
then deploys via SSM `AWS-RunShellScript`:
`git pull --ff-only origin main && docker compose up -d --build --remove-orphans`.

### App AWS Credentials

The app uses an **IAM user** (`aws_iam_user.app`) with an inline least-privilege
policy for SQS + optional Bedrock. **No access key is created in Terraform.**
Create access keys externally (AWS Console, CLI, or admin process) and deliver
them securely to the Lightsail instance (e.g., `.env` file, AWS Secrets Manager,
or shared `~/.aws/credentials`). The app uses the AWS SDK v3 default credential
chain.

## Configure

```bash
cd terraform
cp terraform.tfvars.example terraform.tfvars
# Edit terraform.tfvars with NON-SECRET values only.
```

Example real `terraform.tfvars` shape (replace placeholders; **do not commit**):

```hcl
region                        = "us-east-1"
name_prefix                   = "find-job-vdanviel"
environment                   = "production"
availability_zone             = "us-east-1a"
blueprint_id                  = "ubuntu_24_04"
bundle_id                     = "small_3_0"
# key_pair_name               = "existing-lightsail-key-pair"

ssm_activation_registration_limit = 5
ssm_activation_expiration_days    = 30

github_repository             = "myorg/find-job-vdanviel"
github_deploy_branch          = "main"

root_volume_size                  = 30
root_volume_delete_on_termination = false
visibility_timeout_seconds        = 600
receive_wait_time_seconds         = 20
max_receive_count                 = 3

enable_bedrock   = false
bedrock_model_id = "anthropic.claude-3-5-sonnet-20241022-v2:0"

tags = {
  Owner = "team-name" # placeholder; no secrets
}
```

`terraform.tfvars.example` is committed with placeholders only. Real
`terraform.tfvars`, `*.tfvars`, `*.tfvars.json`, `*.auto.tfvars`,
`*.auto.tfvars.json`, local tfstate/backups, `.terraform/`, saved `*.tfplan` /
`*.plan` / `tfplan`, `override.tf`, `override.tf.json`, `*_override.tf`,
`*_override.tf.json`, `crash.log`, and `crash.*.log` are ignored.
`.terraform.lock.hcl` is **not** ignored. `.tmp/` scratch is not module output.

## Validate (no apply)

```bash
terraform init
terraform fmt
terraform validate
terraform fmt -check
terraform plan   # optional inspection; requires AWS read permissions; review carefully
```

No `terraform apply` is part of this scaffold. No `terraform apply` was run to
create this module. Do not apply until Lightsail networking, instance egress,
SSM hybrid registration, model access, secrets handling, backups, and
least-privilege caller permissions are reviewed. `terraform plan` output +
**state/plans contain sensitive operational detail and possibly secrets if
secrets were added; never put secrets in this module.** Restrict reads; encrypt
at rest; don't paste into shared logs.

## Outputs

- `sqs_queue_url`, `sqs_dlq_url`, `sqs_queue_arn`, `sqs_dlq_arn`
- `aws_region`, `lightsail_instance_name`, `lightsail_instance_public_ip`
- `iam_user_arn`, `iam_user_name` — for external access key creation
- `ssm_activation_id`, `ssm_activation_expiration_date`, `ssm_hybrid_role_arn` —
  for manual SSM registration
- `github_oidc_provider_arn`, `github_deploy_role_arn` — for GitHub Actions
  setup
- `app_env`: **non-secret only** `AWS_REGION`, `SQS_QUEUE_URL`, `SQS_DLQ_URL`,
  `SQS_VISIBILITY_TIMEOUT`, `SQS_MAX_RECEIVE_COUNT`, `SQS_WAIT_TIME_SECONDS`,
  plus `LLM_PROVIDER=amazon-bedrock` + `BEDROCK_MODEL_ID` when
  `enable_bedrock = true`. No `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`,
  `AWS_SESSION_TOKEN`, `AWS_PROFILE`, Telegram/SMTP/LLM secrets, private keys,
  CV secrets, SSM activation code, or other secrets.

```bash
terraform output sqs_queue_url
terraform output sqs_dlq_url
terraform output sqs_queue_arn
terraform output sqs_dlq_arn
terraform output aws_region
terraform output lightsail_instance_name
terraform output lightsail_instance_public_ip
terraform output iam_user_arn
terraform output iam_user_name
terraform output ssm_activation_id
terraform output ssm_activation_expiration_date
terraform output ssm_hybrid_role_arn
terraform output github_oidc_provider_arn
terraform output github_deploy_role_arn
terraform output -json app_env
```

### Output injection into app `.env`

After separately applying an approved plan and manually registering the instance
with SSM, on the Lightsail instance check out your app (nothing is cloned by
cloud-init):

```bash
git clone <your-app-repo-url> find-job-vdanviel   # repo URL must contain no embedded secrets
cd find-job-vdanviel
cp .env.example .env
mkdir -p data db
```

Merge `app_env` lines into `.env`, **not** replace `.env`, so existing
non-secret + secret settings are preserved. If `jq` is installed:

```bash
terraform -chdir=terraform output -json app_env \
  | jq -r 'to_entries[] | "\(.key)=\(.value)"'
# Copy/merge printed lines into .env; then add secrets separately.
```

The printed `app_env` values are non-secret, but generated output files are
local scratch; delete them when no longer needed. Then fill required secrets in
`.env`, not in Terraform:

- **AWS app runtime credentials**: create access keys for the IAM user
  (`iam_user_name` output) and add to `.env` or `~/.aws/credentials`. Do not add
  keys to Terraform.
- **Telegram**: `TELEGRAM_BOT_TOKEN`; chats are discovered automatically when
  they send `/start` or any message (no chat id variable); optional
  `REQUIRE_TELEGRAM_APPROVAL`, approval workflow; no token in
  cloud-init/tfvars/user_data/outputs.
- **SMTP**: `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM`,
  `SMTP_FROM_NAME`, `SMTP_AUTH`, `SMTP_SECURE`, `SMTP_REQUIRE_TLS` as required;
  Gmail uses an **App Password**, never account password; provider/daily quotas
  still apply.
- **LLM**: keep `LLM_PROVIDER` + `BEDROCK_MODEL_ID` from `app_env` when
  `enable_bedrock = true`, or choose another provider and supply only required
  provider secrets: `OPENROUTER_API_KEY`, `OPENROUTER_MODEL`, `GROQ_API_KEY`,
  `GROQ_MODEL`, `OLLAMA_BASE_URL`, `OLLAMA_MODEL`, etc. Secrets stay in
  `.env`/secrets manager; no secret outputs.
- Other app-required secrets/settings in `.env`; `.env`, `.aws`, CV private
  details, SMTP App Passwords, tokens, API keys, KMS secrets, private keys must
  never be committed.

Run:

```bash
docker compose up -d
docker compose logs -f
# Later: docker compose down   # keep app_db; no down -v without backups + confirmation
```

Docker `.dockerignore` adds `.terraform`, `.terraform.tfstate.lock.info`,
`.terraform.lock.hcl`, `*.tfstate`, `*.tfstate.*`, `*.tfvars`, `*.tfvars.json`,
`*.auto.tfvars`, `*.auto.tfvars.json`, `*.tfplan`, `*.plan`, `tfplan`,
`crash.log`, `crash.*.log`, `override.tf`, `override.tf.json`, `*_override.tf`,
`*_override.tf.json`, plus existing `.env`, `.env.*`, `.tmp`, `.git`,
`.opencode`, `PROMPT`, caches, `db/*`, `data/cv.pdf`, and log exclusions.
`.dockerignore` only filters Docker build context; **it does not replace
`.gitignore` or secrets management.** The existing Docker Compose contract still
uses `/app/data`, `/app/db`, named `app_db`, `.env`,
`CV_MD_PATH=/app/data/cv.md`, `CV_PDF_PATH=/app/data/cv.pdf`. App runtime uses
AWS SDK v3 Default Credential Provider Chain (IAM user access keys from `.env`
or shared credentials, or SSM/EC2 credentials if available). Unset accidental
`${HOME}/.aws`, `AWS_PROFILE`, static keys when not intended.
`AWS_EC2_METADATA_DISABLED` must not be `true`.

### Required app inputs

- `data/cv.md`: replace placeholders; real content is app data, not Terraform.
  `data/cv.pdf`: optional scaffolding attachment; **required for actual sent
  generated applications** per app contract. Copy your CV/PDF yourself; no CV
  secrets in Terraform tfvars/user_data/outputs/state.
- `.env`: created from `.env.example` on Lightsail, filled secrets + app
  settings; not committed. `.env.example` placeholders are not real secrets.
  `.aws`: local/shared AWS credentials only if intentionally used; not
  committed; remove optional compose `.aws` mount when unused.

## Persistence, backups, operations

- Lightsail instance includes local SSD storage (bundle-dependent).
  `root_volume_delete_on_termination` equivalent is managed by Lightsail
  snapshot/backup features. SQLite `app_db`, `/app/db`, `/app/data`, retained
  CV/PDF, Docker volume, and any other app data live on local/block storage; app
  uses WAL; no multi-writer shared network FS. Keep **one** app consumer per
  queue/application id.
- Back up `app_db`, `data`, CV/PDF, `.env`, secrets, and any needed Docker
  volume contents with appropriate encrypted, access-controlled backups. For
  SQLite use SQLite-safe backup snapshots or stop writes consistently; don't
  blindly copy active WAL sidecar files. Test restore. Lightsail snapshots and
  SQS DLQ retention are not sufficient backups. DLQ retains poison/failed
  messages up to 14 days; inspect/redrive safely; SQS SSE-SQS protects at rest
  only. `maxReceiveCount=3` affects redrive retry count; app
  `SQS_MAX_RECEIVE_COUNT=3`; app can also explicitly send poison messages to
  DLQ, which is why DLQ `sqs:SendMessage` is allowed.
  `SQS_VISIBILITY_TIMEOUT=600`, `SQS_WAIT_TIME_SECONDS=20`, `SQS_MAX_MESSAGES=1`
  recommended; visibility should cover processing + SMTP pacing + rate limits;
  `ChangeMessageVisibility` used. Keep DB/profile/idempotency history retention
  policy aligned with privacy policy.
- CloudWatch/OS/Docker/app monitoring, alerts, patching, key rotation, backup
  testing, and DLQ inspection are outside this minimal scaffold. OS packages
  update only on first boot. Inbound admin ports: none after running
  `close-default-ports.sh` post-apply. No `terraform apply`, cloud resource
  creation, repo auto-clone, `.env`, CV/PDF, secret creation, model enablement,
  `.tmp` cleanup, app, Dockerfile, `docker-compose`, test, `.env.example`, Deno,
  or unrelated file changes are performed by this Terraform.

## Secure remote state (recommended)

Use remote encrypted S3 with `use_lockfile = true`; no DynamoDB lock table is
needed. Backend blocks cannot use variables; inject non-secret backend config
with `-backend-config` or partial configuration; **do not put secrets in backend
blocks, `.terraform`, plan, or committed tfvars.** Example shape only:

```hcl
terraform {
  backend "s3" {
    bucket       = "REPLACE_WITH_PRIVATE_ENCRYPTED_VERSIONED_STATE_BUCKET"
    key          = "find-job-vdanviel/production.tfstate"
    region       = "us-east-1"
    encrypt      = true
    use_lockfile = true
  }
}
```

Harden S3: encryption at rest (SSE-S3/SSE-KMS with verified KMS permissions),
versioning, block public access, restrictive
`s3:GetObject`/`s3:PutObject`/`s3:ListBucket`, lock
`s3:GetObject`/`s3:PutObject`/`s3:DeleteObject` on `<key>.tflock`, TLS, audit
logs; separate bucket/account bootstrap if required. **Remote encryption doesn't
remove sensitive content in state; restrict reads + plan output + provider
logs.** Local scratch such as `.tmp/` is not output.
