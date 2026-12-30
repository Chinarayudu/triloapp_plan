# Deployment

| | Local | Dev | Prod |
|---|---|---|---|
| Branch | `feature/*`, `hotfix/*` | `develop` | `main` |
| Backend runs on | your laptop (`npm run dev`) | Render free tier, Ohio | Render Starter, Singapore |
| Backend URL | `http://localhost:4000` | `https://triloapp-plan.onrender.com` | `https://api.trilo.win` |
| Database | local Docker Postgres | Neon (old project, us-east-2) | Neon project `triloplan-prod` (Singapore) |
| Redis | none | none | Render Key Value (Starter, persistent, `noeviction`) |
| Uploads | local MinIO | Cloudflare R2 dev bucket | Cloudflare R2 prod bucket (Asia-Pacific) + AWS Rekognition |
| `NODE_ENV` / Cashfree | development / sandbox | development / sandbox | production / production |
| Deploys | — | push to `develop`, after CI passes | push to `main`, after CI passes |

Both Render services use **auto-deploy: after checks pass**, so a push only deploys once the GitHub `build-and-test` check is green.

## Branch workflow

1. New work: `git checkout develop && git pull && git checkout -b feature/<name>`, then a PR into `develop`. Merging deploys dev.
2. Release: a PR from `develop` into `main`. Merging deploys prod.
3. Urgent prod fix: `hotfix/<name>` from `main`, PR into `main`, then merge `main` back into `develop`.

Every migration must keep working with the previous code: Render runs it (pre-deploy command) while the old version is still serving. Add a column in one release; drop the old one in a later release.

## Prod backend (Render service `triloplan-prod`)

Created through the Render API, not the `render.yaml` blueprint (that file describes dev only).

| Setting | Value |
|---|---|
| Region / plan | Singapore / Starter |
| Build | `npm ci --include=dev && npm run build` (dev deps are needed for `tsc`; `NODE_ENV=production` would skip them) |
| Pre-deploy | `node dist/db/migrate.js` |
| Start | `node dist/server.js` |
| Health check | `/health` |
| Custom domain | `api.trilo.win` (Cloudflare DNS, CNAME to the onrender.com host, **not** proxied) |

Environment variables are set in the Render dashboard (service → Environment); the full list is in `.env.example`. Prod-specific points:

- `NODE_ENV=production` requires `CASHFREE_ENV=production` (`src/config/env.ts`) and turns off the OTP bypass and the dev money endpoints.
- `REDIS_URL` is the Key Value store's **internal** connection string. Billing timers (BullMQ) and presence live there, so they survive restarts and deploys.
- `FIREBASE_PRIVATE_KEY` is stored on one line with `\n` escapes.
- `USER_APP_URL=https://thebenching.com`: Cashfree returns users there after paying, so it must be the domain users actually log in on, and it must be whitelisted in Cashfree.
- Phone login goes through Firebase (`/auth/firebase/verify`); Twilio is not configured in prod.
- Cashfree Payouts keys are not set yet; until they are, withdrawals fail with an error instead of paying out (`src/lib/payout.ts`).

One-off commands (seed, admin) run as Render **jobs** or from the service's **Shell** tab:

```bash
node dist/db/seed.js                                         # starting config: commission, gifts, packages, VIP, slabs (skips what exists)
node dist/db/seedAdmin.js +91XXXXXXXXXX admin@example.com 'password-of-8+-chars'
```

## Uploads (Cloudflare R2)

Moved from AWS S3 to R2 in 2026-12, when the AWS account was blocked. The app talks to R2 through the same S3 SDK (`src/lib/s3.ts`), so the settings keep their `AWS_S3_*` names:

- `AWS_S3_ENDPOINT` = `https://<cloudflare-account-id>.r2.cloudflarestorage.com`, `AWS_REGION` = `auto`, `AWS_ACCESS_KEY_ID`/`AWS_SECRET_ACCESS_KEY` = an R2 API token's S3 keys (Object Read & Write, scoped to the one bucket).
- `AWS_S3_PUBLIC_URL` = the bucket's public custom domain (`https://media.trilo.win` on prod). Avatar and gallery URLs are built from it; the server refuses to start with an R2 endpoint and no public URL.
- Only `avatar/*` and `gallery/*` may be public. A custom domain exposes the whole bucket, so a WAF custom rule on the trilo.win zone blocks every other path on the media hostname. KYC, chat, support and grievance files are served only through short-lived presigned URLs.
- CORS on the bucket: `PUT`, `GET`, `HEAD` from every frontend origin (thebenching.com, www, host, admin). **Add any new frontend domain here.**
- Chat-photo moderation stays on AWS Rekognition with its own keys: `REKOGNITION_ACCESS_KEY_ID`/`REKOGNITION_SECRET_ACCESS_KEY`/`REKOGNITION_REGION` (IAM user allowed only `rekognition:DetectModerationLabels`). Images are sent as bytes, not an S3 reference. Production refuses to start without these.

## Frontends (Cloudflare Pages)

| App | Repo (Vaddiarun) | Pages project | Address |
|---|---|---|---|
| User | `user_app_dating` | `triloplan-app` | `thebenching.com`, `www.thebenching.com` |
| Host | `dating_host_app` | `triloplan-host` | `host.thebenching.com` |
| Admin | `dateingappadminpage` | `triloplan-admin` | `admin.thebenching.com` |

- Each repo has `.github/workflows/deploy-prod.yml`: every push to `main` builds with the prod settings (API URL + Firebase web config, set under both `VITE_` and `VIBE_` names) and publishes with `wrangler pages deploy`. It refuses to publish a build that doesn't contain `api.trilo.win`, so a renamed env variable can't silently ship the dev API URL from the repo's `.env`.
- Each repo needs the secret `CLOUDFLARE_API_TOKEN` (a token with only Account → Cloudflare Pages → Edit).
- `app.`, `host.` and `admin.trilo.win` 301-redirect to the thebenching.com addresses (Cloudflare redirect rules on the trilo.win zone), keeping path and query string. `api.trilo.win` is not redirected.

## Adding a new frontend domain — checklist

Missing any of these breaks something quietly:

1. Cloudflare: add the domain to the Pages project (Custom domains) and a proxied CNAME to `<project>.pages.dev`.
2. **Firebase → Authentication → Settings → Authorized domains**: add it, or phone OTP never arrives (`BUG_HISTORY.md`, 2026-11-22).
3. R2 bucket CORS: add the origin, or uploads fail in the browser.
4. If it's the user app's main address: update `USER_APP_URL` on Render and whitelist the domain in the Cashfree production dashboard.

## Dev (Render)

The Render service deploys `develop` (`render.yaml`). Its `DATABASE_URL` points at the old Neon project. Dev never gets prod keys.

## Later: AWS (Option A)

`Dockerfile`, `docker-compose.prod.yml`, `deploy.sh`, `setup-server.sh` and `.github/workflows/deploy-prod.yml` are the EC2 setup planned for when traffic outgrows one Render instance. They are unused today: the GitHub deploy job is skipped while the repo variable `PROD_INSTANCE_ID` is unset. The one-time AWS setup for that path:

1. **ECR**: private repository `triloplan-api`, lifecycle rule keeping the last 10 images.
2. **SSM parameters** (SecureString): `/triloplan/prod/app/<NAME>` per app setting, plus `/triloplan/prod/cloudflare-tunnel-token`. Multi-line values on one line with `\n` escapes; use `CASHFREE_PAYOUT_PUBLIC_KEY`, not `..._PATH`.
3. **Server IAM role** `triloplan-prod-server`: `AmazonSSMManagedInstanceCore`, `AmazonEC2ContainerRegistryReadOnly`, and `ssm:GetParametersByPath`/`ssm:GetParameter` on `parameter/triloplan/prod/*`.
4. **Server**: Amazon Linux 2023 arm64, t4g.small, 20 GB gp3, no inbound rules, user data = `setup-server.sh`; CloudWatch `StatusCheckFailed_System` alarm with Recover; daily DLM snapshots (keep 7).
5. **Cloudflare Tunnel** with public hostname `api.<domain>` → `http://api:4000`.
6. **GitHub OIDC role** `triloplan-github-deploy`, trusted only for `repo:Chinarayudu/triloapp_plan:environment:production`, allowed to push to the ECR repo and `ssm:SendCommand` on the instance.
7. **GitHub**: environment `production` with `AWS_REGION`, `AWS_DEPLOY_ROLE_ARN`, `PROD_INSTANCE_ID`.

On the server (SSM Session Manager):

```bash
cd /opt/triloplan
sudo docker compose ps
sudo docker compose logs -f --tail 200 api
```
