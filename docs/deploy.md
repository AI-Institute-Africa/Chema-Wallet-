# Deploying Chema Wallet

This covers how to run the platform on any Docker host. It does not cover whether it may take real money; that is decided by the go-live gates in `docs/evidence/go-live-gates.md`, which are all NOT-MET. A deployment made from this guide is a **pilot or staging environment on mock rails** until those gates are signed.

## What runs

| Service | Image | Purpose |
|---|---|---|
| `caddy` | caddy:2 | TLS (automatic certificates), routing for three hostnames, staff-portal IP allow-list, blocks `/metrics` from outside |
| `web` | `apps/web/Dockerfile` | Public memorial pages, contribute flow, family PWA |
| `admin` | `apps/admin/Dockerfile` | Staff portal |
| `api` | `apps/api/Dockerfile` | Fastify API (the only system of record) |
| `worker` | same image, `worker.ts` | Outbox relay, notifications, malware scans, reconciliation, SLA sweeps, AML rules, audit anchoring |
| `migrate` | same image, `db/cli.ts` | One-shot: applies `db/migrations`, then exits; api and worker wait for it |
| `postgres` | postgres:16 | Bundled for a pilot. Prefer managed Postgres with PITR in production |
| `redis` | redis:7 (AOF on) | BullMQ job queue |
| `clamav` | clamav/clamav | Scans every upload; documents stay unusable until scanned CLEAN |

Files: `docker-compose.prod.yml`, `deploy/Caddyfile`, `.env.production.example`.

## Before the first start

1. **Host**: Linux VM with Docker Engine and Compose v2, at least 4 GB RAM (ClamAV alone needs about 1.5 GB), with ports 80/443 open.
2. **DNS**: point three names at the host: web (e.g. `chema.example.org`), API (`api.…`) and portal (`ops.…`).
3. **Configuration**: run `cp .env.production.example .env.production` and fill it in. Generate each key with `openssl rand -base64 32`.
   - `CHEMA_AUTH_SECRET` and `CHEMA_DATA_KEY` are required. **Escrow `CHEMA_DATA_KEY`**: without it, every stored document and sealed field is unrecoverable.
   - Set `CHEMA_ADMIN_ALLOW_CIDRS` to the office or VPN ranges.
   - Set `CHEMA_METRICS_TOKEN` if Prometheus will scrape `api:7600/metrics` from inside the network.
   - Set `CHEMA_AUDIT_S3_*` to a bucket **created with Object Lock**, ideally in a separate account, with write-only credentials. Without it, anchors go to a local volume, which does not protect against someone who controls the host.
4. **Build and start**:
   ```sh
   docker compose -f docker-compose.prod.yml --env-file .env.production up -d --build
   docker compose -f docker-compose.prod.yml --env-file .env.production ps
   ```
   `NEXT_PUBLIC_API_URL` is compiled into the web and portal images. Rebuild them when the API hostname changes.
5. **First staff account** (prints the authenticator secret once):
   ```sh
   docker compose -f docker-compose.prod.yml --env-file .env.production run --rm api \
     node --import tsx packages/ops/src/enroll-cli.ts --login admin.one --role FIDELITY_ADMIN --name "A One"
   ```
   Further staff are enrolled from the portal (Staff & roles), maker-checker.

## Smoke checks after every deploy

- `https://<api>/health` returns `{ ok: true, version }`, and `https://<api>/health/ready` returns `db: "up"`.
- `https://<web>/` loads and `https://<web>/manifest.webmanifest` is served.
- The portal sign-in works with password + authenticator code. Outside the allow-list the portal returns 403.
- `docker compose logs worker` shows no `malware scanner not configured` warning. ClamAV takes a few minutes to load its signatures on first start.
- Verify the audit chain: `docker compose run --rm api node --import tsx packages/core/src/audit/verify-cli.ts --anchors-s3`, or `--anchors /data/anchors/audit-anchors.jsonl` with the file sink.

## Demo site

A hosted demo (no real customers, no real money) can let people sign in with one fixed code instead of a real SMS or WhatsApp code. Set both `CHEMA_DEPLOYMENT=demo` and `CHEMA_DEMO_OTP_CODE=123456` (see `.env.production.example`). Then:

- every sign-in and step-up code is that number, so anyone who knows a phone number can act as that person. The sign-in screen shows the code and fills it in, and family forms start with sample details;
- the Fidelity link uses its mock, like the payment rails;
- without `CHEMA_CLAMD_HOST`, uploads use the mock scanner and are **not** virus-scanned (outside a demo site they would stay unusable);
- the API logs a `DEMO SITE` warning at start-up.

`CHEMA_DEMO_OTP_CODE` without `CHEMA_DEPLOYMENT=demo` is ignored in production. Never set either on a deployment that real families use.

## Flags that stay OFF at deployment

Every flag defaults to its safe value; nothing needs setting to deploy. These must **not** be turned on until the named decision is signed (see `docs/evidence/flag-audit.md`):

| Flag(s) | Blocked by |
|---|---|
| `live_funds.enabled`, `pilot.*` | D01 legal perimeter, D02 custody |
| `rail.ecocash`, `rail.onemoney`, `rail.card` (live) | D06/D07 contracts + certification |
| `fidelity.claims_link` | D14 Fidelity API owners |
| `channel.whatsapp` (Meta), `channel.sms` | D16 provider, templates, consent |
| `fees.enabled`, `commissions.enabled`, `marketing.enabled` | D08 and docs/13 value model; marketing also needs a Legal/DPO notice (`marketing.notice_version`) |
| `aml.*` thresholds, `aml.sanctions_screening` | D01: Compliance/MLRO set thresholds and choose the list provider |
| `kyc.full_enabled`, `kyc.full_max_minor` | D01: Compliance approves the full-KYC tier |
| `staff.sso_enabled` | D14: IdP chosen; the IdP must assert MFA (`amr`/`acr`) |
| `ai.*` | `docs/ai-register.md` row completed and signed |
| `verification.sla_hours` | D05: verification SLA agreed |

Financial flags need dual approval in the portal (Config & flags).

## Known limits of this deployment

- **Customer sign-in codes are not delivered.** OTP delivery is a mock until D16 (SMS/WhatsApp provider). Contributors can give without an account. Families cannot sign in to create or manage wallets on a deployed environment until a provider is integrated; `CHEMA_DEV_OTP_FILE` is refused in production by design.
- **Documents live on a Docker volume** (`blobs`, encrypted at rest with `CHEMA_DATA_KEY`). Back the volume up with the database. Moving to object storage needs a new `BlobStore` adapter.
- **One API replica** in this compose file. Several replicas work (rate limits share Redis), but run a single worker: its timed loops (recon, sweeps, anchors) are not leader-elected.
- **No registry push.** CI builds the images but does not publish them; choose a registry and tag scheme for your platform.

## Backups and restore

- Postgres: nightly `pg_dump` (or managed PITR) **plus** the `blobs` volume, taken together. `scripts/restore-drill.sh` proves a restore is whole: it checks row counts, that the ledger nets to zero and that the audit chain verifies. Run it against a production backup before go-live (gate 7).
- Redis holds only queued jobs. Losing it delays work and does not lose money state: the outbox in Postgres is replayed.
- The audit anchor bucket is never restored or rewritten; it is the reference a restore is checked against.

## Monitoring

Scrape `GET http://api:7600/metrics` with `Authorization: Bearer $CHEMA_METRICS_TOKEN`. Suggested alerts:

| Metric | Alert when |
|---|---|
| `chema_db_up` | 0 for 2 scrapes |
| `chema_outbox_pending` | rising for 15 min (worker down or Redis unreachable) |
| `chema_outbox_failed`, `chema_notifications_dead` | > 0 |
| `chema_payments_pending_unknown` | > 0 for longer than the rail's status-poll window |
| `chema_recon_exceptions_open`, `chema_aml_alerts_open`, `chema_kyc_checks_pending`, `chema_approvals_pending` | above the team's queue SLA (D09) |
| `chema_http_requests_total{status="5xx"}` | rate above baseline |

Logs are JSON on stdout (pino); personal data is masked at the source.

## Upgrade and rollback

1. Set `APP_VERSION` to the new release, then run `up -d --build`. `migrate` runs first; api and worker start only if it succeeds.
2. Migrations are forward-only and additive. To roll back the application, redeploy the previous images; do not reverse migrations. A release that cannot run on the newer schema must ship a fix forward.
3. Ledger and audit tables are append-only at the database level, so a bad release cannot rewrite history. Corrections are compensating entries made in the portal.
