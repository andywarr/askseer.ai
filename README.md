# Seer

Seer is an AI-powered insight platform for product teams. It is designed to help product teams generate insights and evaluate workflows with ease.

## Monorepo Structure

This project is a monorepo managed with Yarn Workspaces (Yarn v4).

- **`apps/nextjs-app`**: The primary user-facing web application built with Next.js, React 19, and TailwindCSS (port `3000`).
- **`apps/db-worker`**: A backend database worker performing asynchronous database updates, balance operations, and Resend email dispatches (port `3001`).
- **`apps/ai-worker`**: An SQS-backed AI worker handling heuristic evaluations, cognitive walkthroughs, personas, qualitative analysis, contextual inquiry, and diarization using OpenAI APIs.
- **`apps/cron-worker`**: *(Optional)* A scheduler that triggers recurring tasks, notifications, and interview reminders against the Next.js app.
- **`apps/db`**: Dedicated Prisma schema (`prisma/schema.prisma`) and database client generator.
- **`apps/shared`**: Shared constants, pricing, job schemas, and logging utilities.
- **`apps/figma-plugin`**: *(Optional)* Figma integration for exporting frames/pages directly to Seer for analysis.
- **`packages/ai-release-notes`**: Utility package for generating AI release notes.

---

## Prerequisites

Before starting, make sure you have the following installed:
- [Node.js](https://nodejs.org/) v22+
- [Yarn](https://yarnpkg.com/) v4+ (`corepack enable`)
- [PostgreSQL](https://www.postgresql.org/) v16+

---

## Required vs. Optional Services

You do **not** need every integration in `.env.example` to run Seer locally. Use the matrix below to decide what to set up:

| Service | Status | What It Powers |
| --- | --- | --- |
| **PostgreSQL** | **Required** | Primary database for users, teams, studies, files, and results |
| **Auth (`AUTH_SECRET` + Google OAuth)** | **Required** | NextAuth v5 session encryption and Google sign-in |
| **AWS S3 + SQS + IAM** | **Required** | Private file uploads/presigned URLs (S3) and AI job queue (`ai-worker` validates all 5 AWS vars on startup) |
| **OpenAI API** | **Required** | Running AI evaluations, walkthroughs, personas, qualitative analysis, and voice interviews |
| **Resend** | **Optional** *(recommended)* | Email/OTP sign-in, team invites, and study completion notification emails (not needed if using Google OAuth only) |
| **Stripe** | **Optional** | Purchasing additional credits/funds (new users automatically receive a starter balance locally via `INITIAL_BALANCE_CENTS` in `apps/shared/pricing.ts`) |
| **LiveKit** | **Optional** | Real-time moderated Live Sessions and session recordings |
| **Figma OAuth & Plugin** | **Optional** | Importing designs directly from Figma and using `apps/figma-plugin` |
| **Google Maps API** | **Optional** | Location autocomplete inputs |
| **Google Analytics** | **Optional** | Site traffic analytics (`NEXT_PUBLIC_GA_MEASUREMENT_ID`) |
| **AWS CloudWatch Logs** | **Optional** | Production log shipping only (automatically skipped when `NODE_ENV !== "production"`) |
| **Cron Worker** | **Optional** | Automated interview reminders and recurring scheduled jobs |
| **Announcement Banner** | **Optional** | Site-wide UI banner (`NEXT_PUBLIC_ANNOUNCEMENT_BANNER*`) |

---

## Step-by-Step Setup Guide

### Step 1: Clone & Install Dependencies

```bash
git clone git@github.com:andywarr/askseer.ai.git
cd askseer.ai
yarn install
```

### Step 2: Create Your Local PostgreSQL Database

Create a local PostgreSQL database (for example, `askseer`):

```bash
createdb askseer
```

Your local connection string will look like:

```env
DATABASE_URL="postgresql://postgres@localhost:5432/askseer"
```

*(Adjust the username, password, and port to match your local PostgreSQL setup.)*

### Step 3: Set Up AWS (S3 Bucket, SQS Queue, and IAM User) — Required

Seer stores uploaded designs, logos, and recordings in a **private** S3 bucket (accessed via presigned URLs) and queues background AI jobs through an SQS queue in the **same AWS region**.

#### 3a. Create the S3 Bucket
1. Open the **AWS Console → S3 → Create bucket**.
2. Choose your **AWS Region** (e.g., `us-east-1` or `us-east-2` — use the same region for SQS and `AWS_REGION` across all `.env` files).
3. Enter a globally unique **Bucket name** (e.g., `seer-dev-<your-name>`).
4. Leave **ACLs disabled (recommended)**, **Block all public access** checked **ON**, **Versioning** disabled, and **Default encryption** set to **SSE-S3**.
5. Click **Create bucket**.

#### 3b. Configure S3 CORS (Required for browser uploads)
Seer uploads files directly from `http://localhost:3000` to S3 using presigned `PUT` URLs.

1. Open your bucket → **Permissions → Cross-origin resource sharing (CORS) → Edit**.
2. Paste this JSON (add your production domain to `AllowedOrigins` when deploying) and click **Save changes**:

```json
[
  {
    "AllowedHeaders": ["*"],
    "AllowedMethods": ["GET", "PUT", "POST", "HEAD"],
    "AllowedOrigins": ["http://localhost:3000"],
    "ExposeHeaders": ["ETag"],
    "MaxAgeSeconds": 3000
  }
]
```

#### 3c. Create the SQS Queue
1. Open **AWS Console → SQS** (in the **same region** as your S3 bucket) → **Create queue**.
2. Select **Standard**, give it a name (for example, the same name as your S3 bucket), leave the defaults, and click **Create queue**.
3. Copy the queue **URL** (`AWS_SQS_QUEUE_URL`) and **ARN** (needed for the IAM policy below).

#### 3d. Create a Least-Privilege IAM User & Access Key
1. Open **AWS Console → IAM → Users → Create user** (e.g., `seer-dev-local`). Leave Console access unchecked.
2. Create the user, open it → **Permissions → Add permissions → Create inline policy → JSON**, and paste (replacing `YOUR_BUCKET_NAME` and `YOUR_SQS_QUEUE_ARN`):

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "SeerS3Bucket",
      "Effect": "Allow",
      "Action": ["s3:ListBucket"],
      "Resource": "arn:aws:s3:::YOUR_BUCKET_NAME"
    },
    {
      "Sid": "SeerS3Objects",
      "Effect": "Allow",
      "Action": [
        "s3:GetObject",
        "s3:PutObject",
        "s3:DeleteObject"
      ],
      "Resource": "arn:aws:s3:::YOUR_BUCKET_NAME/*"
    },
    {
      "Sid": "SeerSQS",
      "Effect": "Allow",
      "Action": [
        "sqs:SendMessage",
        "sqs:ReceiveMessage",
        "sqs:DeleteMessage",
        "sqs:GetQueueAttributes",
        "sqs:ChangeMessageVisibility"
      ],
      "Resource": "YOUR_SQS_QUEUE_ARN"
    }
  ]
}
```

3. Open the user's **Security credentials → Access keys → Create access key** → choose **Local code**, and save the **Access key ID** (`AWS_ACCESS_KEY_ID`) and **Secret access key** (`AWS_SECRET_ACCESS_KEY`).

### Step 4: Set Up Google OAuth — Required

Seer uses NextAuth v5 with Google OAuth (`openid`, `email`, and `profile` scopes only — no Google app verification is required in Testing mode).

1. Open **[Google Cloud Console → Google Auth Platform](https://console.cloud.google.com/auth/overview)** and select or create a project (e.g., `seer-dev`).
2. Under **Overview / Get Started**, configure the consent screen:
   - **App name:** `Seer Dev`
   - **Audience:** `External`
   - **User support & contact email:** your email address
3. Under **Audience → Test users**, click **Add users** and add the Google email address(es) you will sign in with locally.
4. Go to **Clients → Create client**:
   - **Application type:** `Web application`
   - **Name:** `Seer Local Dev`
   - **Authorized JavaScript origins:** `http://localhost:3000`
   - **Authorized redirect URIs:** `http://localhost:3000/api/auth/callback/google`
5. Click **Create** and copy the **Client ID** (`AUTH_GOOGLE_ID`) and **Client secret** (`AUTH_GOOGLE_SECRET`).

### Step 5: Get an OpenAI API Key — Required

1. Create an API key at [platform.openai.com/api-keys](https://platform.openai.com/api-keys).
2. Set `OPENAI_API_KEY` in both `apps/nextjs-app/.env.local` and `apps/ai-worker/.env`.
3. Check the model names configured in `apps/ai-worker/.env` (`HE_EVAL_MODEL`, `CW_MODEL`, `PERSONA_MODEL`, `DEDUPE_MODEL`, `QUALITATIVE_ANALYSIS_MODEL`, `DIARIZATION_MODEL`, etc.) and `INTERVIEW_REALTIME_MODEL` in `apps/nextjs-app/.env.local`, and override any defaults to match the OpenAI models enabled on your account.

### Step 6: Configure Environment Files

Copy each `.env.example` template and fill in your values. Several secrets are shared across apps and **must match**:

| App | File to Create | Template | Required Variables |
| --- | --- | --- | --- |
| **Next.js Web App** | `apps/nextjs-app/.env.local` | `apps/nextjs-app/.env.example` | `DATABASE_URL`, `NEXTAUTH_URL`, `AUTH_TRUST_HOST`, `AUTH_SECRET`, `AUTH_GOOGLE_ID`, `AUTH_GOOGLE_SECRET`, `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `AWS_REGION`, `AWS_BUCKET_NAME`, `AWS_SQS_QUEUE_URL`, `DB_WORKER_URL`, `OPENAI_API_KEY` |
| **DB Worker** | `apps/db-worker/.env` | `apps/db-worker/.env.example` | `DATABASE_URL`, `AUTH_SECRET` *(must match Next.js)*, `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `AWS_REGION`, `AWS_BUCKET_NAME` |
| **AI Worker** | `apps/ai-worker/.env` | `apps/ai-worker/.env.example` | `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `AWS_REGION`, `AWS_BUCKET_NAME`, `AWS_SQS_QUEUE_URL`, `DB_WORKER_URL` (`http://localhost:3001`), `OPENAI_API_KEY` |
| **Cron Worker** *(Optional)* | `apps/cron-worker/.env` | `apps/cron-worker/.env.example` | `NEXTJS_APP_URL` (`http://localhost:3000`), `CRON_SECRET` *(must match Next.js `CRON_SECRET`)* |

Generate `AUTH_SECRET` (and `CRON_SECRET` if using `cron-worker`) with:

```bash
openssl rand -base64 32
```

> **Note:** Prisma reads `DATABASE_URL` when running workspace commands in `apps/db`. Make sure `DATABASE_URL` is exported in your shell or present in `apps/db/.env` (or `apps/nextjs-app/.env`) before running Prisma commands.

### Step 7: Push Schema & Generate Prisma Client

```bash
# Generate Prisma Client
yarn workspace @askseer/db db:generate

# Sync the Prisma schema to your PostgreSQL database
DATABASE_URL="postgresql://postgres@localhost:5432/askseer" yarn workspace @askseer/db db:push
```

> **Seed data note:** Heuristic Evaluations and Cognitive Walkthroughs rely on reference records in the `HeuristicFamily`, `Heuristic`, and `CWQuestion` tables (e.g., global heuristic families with `companyId = NULL`). If you are starting from a completely empty database, populate those tables before running Heuristic Evaluation or Cognitive Walkthrough studies.

### Step 8: Start the Development Servers

Run the three core services in separate terminals:

```bash
# Terminal 1 — Next.js Web App (http://localhost:3000)
yarn dev:web

# Terminal 2 — DB Worker (http://localhost:3001)
yarn dev:db

# Terminal 3 — AI Worker (polls SQS for background jobs)
yarn dev:ai
```

Optional fourth terminal if you configured `cron-worker`:

```bash
# Terminal 4 — Cron Worker (optional)
yarn dev:cron
```

Open [http://localhost:3000](http://localhost:3000) and sign in with Google to verify your setup.

---

## Optional Integrations

Configure any of these only if you need the corresponding feature:

- **Resend (Email / OTP sign-in & notifications):** Create an API key at [resend.com](https://resend.com) and set `AUTH_RESEND_KEY` and `AUTH_RESEND_FROM` in both `apps/nextjs-app/.env.local` and `apps/db-worker/.env`.
- **Stripe (Billing & credit purchases):** Add `NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY`, `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, and `CREDIT_PRICE_FROM_ENV` in `apps/nextjs-app/.env.local`. Use `stripe listen --forward-to localhost:3000/api/funds/webhook` to test webhooks locally.
- **LiveKit (Live Sessions & recordings):** Create a project on [LiveKit Cloud](https://livekit.io/) and set `NEXT_PUBLIC_LIVEKIT_URL`, `LIVEKIT_API_KEY`, and `LIVEKIT_API_SECRET` in `apps/nextjs-app/.env.local`.
- **Figma (OAuth import & Figma plugin):** Register an OAuth app in Figma with callback `http://localhost:3000/api/figma/callback` and set `FIGMA_CLIENT_ID`, `FIGMA_CLIENT_SECRET`, `FIGMA_REDIRECT_URI`, and `FIGMA_PLUGIN_API_KEY` in `apps/nextjs-app/.env.local`. See `apps/figma-plugin/README.md` for building the plugin.
- **Google Maps (Location autocomplete):** Enable the Places API in Google Cloud Console and set `NEXT_PUBLIC_GOOGLE_MAPS_API_KEY` in `apps/nextjs-app/.env.local`.
- **Google Analytics:** Set `NEXT_PUBLIC_GA_MEASUREMENT_ID` in `apps/nextjs-app/.env.local`.
- **AWS CloudWatch Logs (Production only):** When `NODE_ENV=production`, create log groups matching `LOG_GROUP_NAME` (`seer-web`, `seer-db`, `seer-ai`), set `LOG_STREAM_NAME`, and grant the IAM user `logs:DescribeLogStreams`, `logs:CreateLogStream`, and `logs:PutLogEvents`.
- **Production Process Manager:** See [ecosystem.config.cjs](ecosystem.config.cjs) for the PM2 cluster configuration used to run `seer-web`, `seer-db`, `seer-ai`, and `seer-cron` in production.

---

## Useful Workspace Commands

```bash
yarn build        # Build all workspaces
yarn type-check   # Type-check all workspaces
yarn test         # Run test suites across workspaces
```

---

## License

This software is licensed under the **PolyForm Noncommercial License 1.0.0**.

You are free to use, modify, and share this software for non-commercial purposes (personal use, study, testing, non-profit or research purposes). Any commercial use, including running it on behalf of a commercial business or using it to generate monetary compensation, is strictly prohibited. For the full terms, see the [LICENSE](LICENSE) file.
