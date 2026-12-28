# PROGRESS

Decisions and assumptions live in [docs/decision-log.md](docs/decision-log.md).

## Status
| Phase | State | Date |
|---|---|---|
| P00 bootstrap | done | 2026-11-10 |
| P01 identity/audit/consent | done | 2026-11-10 |
| P02 ledger | done | 2026-11-10 |
| P03 payments | done | 2026-11-10 |
| P04 wallet + verification | done | 2026-11-10 |
| P05 public page + contribute | done | 2026-11-10 |
| P06 Fidelity claims link | done | 2026-11-10 |
| P07 payouts/governance/closure | done | 2026-11-10 |
| P08 WhatsApp | done | 2026-11-11 |
| P09 admin portal + recon + reports | done | 2026-11-11 |
| P10 hardening + acceptance | done (mocks; go-live gates NOT-MET) | 2026-11-11 |
| Proposal gaps (section 1) + deployment prep | done (all new features flag-off) | 2026-12-10 |

## Open decisions D01–D20 (all OPEN at end of P10; owner → safe default in force)
| ID | Owner | Safe default in force |
|---|---|---|
| D01 legal perimeter | Legal, Compliance | `live_funds.enabled=false`: LIVE adapters cannot register or collect |
| D02 custody/float/settlement | Finance, Legal | same hard gate; no live settlement accounts |
| D03 benefit recipient ≠ admin | Claims, Legal, Finance | benefit route BLOCKED on mismatch; written approval + maker-checker to unblock |
| D04 authority + approval thresholds | Claims, Ops | `approvals.payout_high_value_minor` unset ⇒ every payout dual-approved |
| D05 death-verification standard/SLA | Claims, Ops | 3 evidence types; `verification.sla_hours` unset ⇒ no SLA promised |
| D06 MVP rails | Partnerships, Finance | `rail.*` false; mock adapters only |
| D07 card scope/FX/chargebacks | Finance, Partnerships | `rail.card` false |
| D08 fee model | Product, Finance | fee schedule empty, `fees.enabled=false` ⇒ no fee, no fee copy |
| D09 recon tolerance/SLA/emergency release | Finance, Ops | zero tolerance ⇒ exception + TXN hold (never blanket); SLA still code constants |
| D10 claim auto-approval/arrears | Claims | all claims manual (Fidelity decides) |
| D11 excess funds/refund policy | Product, Finance, Legal | closure blocked while residual > 0; every refund a manual dual-approved case |
| D12 retention schedule | DPO, Legal | retain; nothing auto-deleted |
| D13 privacy roles/cross-border | DPO, Legal | `data.cross_border=false` |
| D14 Fidelity APIs/owners/SLAs | Fidelity IT, Claims | `fidelity.claims_link=false`; MockFidelity + unconfigured stub (503) |
| D15 languages/support | Product | English only; sn/nd i18n-ready |
| D16 WhatsApp/SMS provider | Product, IT, DPO | simulator only; Meta stub refuses to send; `channel.sms=false` |
| D17 parlours/direct settlement | Ops, Finance | direct settlement OFF; manual payee + name check + dual approval |
| D18 IPEC/RBZ formats | Compliance | generic CSV marked `GENERIC_CSV_PENDING_D18` |
| D19 pilot caps/go-no-go/rollback | Exec, Risk, Ops | `pilot.enabled=false`, caps unset ⇒ no live traffic (enforced P10) |
| D20 after-hours support | Ops | runbook placeholder; no single-person money decisions after hours |

## Known gaps (after the 2026-11-11 gaps tranches)
- Security: Ops/finance cannot read the override evidence it uploads (document.read unchanged, see Decisions).
- Audit: `audit:verify --anchors[-s3]` is not yet part of the restore drill / CI.
- Ops: recon exceptions at escalation level 0 show the stored (creation-time) SLA in views even when a configured SLA ages them (the 0015 guard lets the stored SLA move only with an escalation).
- UI: the browser click-through runs against a MOCKED API; the family/portal screens were not driven end to end against Postgres + API + worker. OVERRIDE_EVIDENCE upload in the portal is still unwired.
- Load: only the contribution path was load-tested; payouts, claims and WhatsApp at volume were not. Settlement throughput was measured through the sequential test-harness pump, not the BullMQ worker.
- Resilience: restore drill is local (compose Postgres); no production-size restore, PITR or replica failover test; RTO/RPO undefined.

- UI redesign: the memorial/owner pages and the photo upload were checked in the browser against a MOCKED API only (not Postgres + API + worker). `next dev` was not checked with the nonce'd theme script.
- Deployment (2026-12-10): customer OTP delivery is a mock until D16, so families cannot sign in on a deployed environment (contributing works without an account). Documents live on a Docker volume (no object-store `BlobStore`). Images are built in CI but not pushed. The new screens (`/id-check`, `/wallets/[id]/mandate`, `/q/aml`, `/q/kyc`, SSO callback) were typechecked and unit-tested at the helper level, not clicked through in a browser.

## Pilot recommendation (for the D19 owners; nothing here is enabled)
1. Preconditions: go-live gates 1–9 met (docs/evidence/go-live-gates.md), certified rail adapters, a named recon owner and support rota.
2. Envelope: `pilot.enabled=true` with small caps, e.g. `pilot.max_wallets` 20–50 and `pilot.max_amount_minor` sized to one typical contribution ceiling; `approvals.payout_high_value_minor` left UNSET (every payout dual-approved); one rail first (EcoCash), `rail.card` off; `fees.enabled` off; `fidelity.claims_link` off until D14 is settled (community-only wallets work without it).
3. Kill switches, fastest first: `contributions.enabled=false` (stops new money at once), `payouts.enabled=false` (stops new submissions; in-flight polling continues), `pilot.enabled=false` or `live_funds.enabled=false` (live rails disappear from every list on the next request). All are financial flags: the change needs a second Fidelity admin, so name two on-call admins.
4. Rollback: switching rails off never strands money in flight (poll/recon keep running); refunds stay manual dual-approved cases; ledger corrections only by compensating entries. Run `pnpm audit:verify` and a recon run before and after any rollback.
5. Monitor daily: recon exceptions by age, PENDING_UNKNOWN payments, DEAD notifications, RAIL_DOWN payouts, the management KPIs (`/admin/reports/management`).

## Gotchas / handoff to next phase
- Transactions: web page `/wallets/[id]/transactions` (filters, expandable rows, CSV via fetch with the session header, print); owner view shows the last 5 lines (`recent-activity.tsx`). e2e fixture `tools/e2e/tests/tx-fixture.ts`; any test that opens the owner view with privacy mocked must also mock `GET /wallets/:id/transactions`.
- UI redesign: e2e (`pnpm --filter @chema/e2e test`, ports 3100/3101 + a fixture API on 3199 for the server-rendered public page: `tools/e2e/mock-api-server.mjs`, `tests/memorial-fixture.json`). `SHOT_DIR=<dir>` also writes `mem-shot-*.png` screenshots. Build both apps WITHOUT `NODE_ENV=development` in the environment (Next prerender of `/_global-error` fails otherwise).
- UI redesign: new public/owner copy lives under `memorial.*` / `time.*` in the catalogue; pure display helpers + tests in `apps/web/src/lib/memorial.ts`. A new screen gets the theme by using `.panel`/`.card`, `.pill`, `.submit`; do not add colours outside the tokens.
- Gaps UI e2e: build both apps first (`pnpm --filter @chema/web build && pnpm --filter @chema/admin build`), then `pnpm --filter @chema/e2e test` (starts `next start` on 3100 + 3101 itself, leaving 3000/3001 for a manual stack; ports must be free; the mocked API origin is never contacted, so it is safe next to a running API; ~15 s, 15 tests). The API is mocked in the browser: specs in `tools/e2e/tests/*.spec.ts`, helpers in `support.ts` (`mockApi(page, {"METHOD /path": json | {status,json} | fn})`, `open(page, url)` = load + CSP nonce check, `expectClean`). Chromium comes from the shared Playwright cache (`pnpm --filter @chema/e2e exec playwright install chromium` if missing). Ports busy locally ⇒ `E2E_WEB_PORT=… E2E_ADMIN_PORT=…`. Runs in CI (job `e2e`, pinned to ubuntu-24.04: Playwright 1.58 has no Chromium for 26.04).
- Gaps UI: a page that needs the nonce must be dynamically rendered; the root layout's `await connection()` does that for every route — keep it. Client-side navigations load chunks without a nonce (allowed by `'strict-dynamic'`), so check nonces right after a full load, not after clicking around.
- P10 evidence: `docs/evidence/` (traceability, flag-audit, load-test, security-and-resilience, go-live-gates). Load tool: `CHEMA_TEST_DATABASE_URL=… pnpm --filter @chema/api load -- --wallets 40 --contributions 4000 --concurrency 32` (`--keep` leaves the DB for `scripts/restore-drill.sh <db>`). Gap tests for docs/14: `packages/ops/src/acceptance.test.ts`; chaos: `packages/payouts/src/chaos.test.ts`; pilot caps: `packages/payments/src/pilot.test.ts`.
- New route ⇒ it is in the security sweep automatically. Public-by-design routes must be added to `PUBLIC` in `apps/api/src/security.test.ts`, self-scoped ones to `SELF_SCOPED`.
- Next migration = 0020 (0019: wallet.description, aml_alert, aml_screening, kyc_check, contribution marketing columns, staff_sso_attempt).
- Deploy: `docs/deploy.md`. Prod compose `docker-compose.prod.yml --env-file .env.production`; the web/admin images bake `NEXT_PUBLIC_API_URL` at build. New env: `CHEMA_METRICS_TOKEN`, `CHEMA_CLAMD_HOST/PORT`, `CHEMA_AUDIT_S3_*`, `CHEMA_OIDC_*`, `NEXT_PUBLIC_STAFF_SSO`.
- Admin portal (P09): `OpsService` (`@chema/ops`): `.commands` (`ledgerAdjust`, `reconAssign`, `reconResolve`, `staffEnroll`, `staffSetDisabled`, `staffAssign`, `staffUnassign`, `flagRequest`, `flagApply`, `supportClose`, `decide`), `.queues` (`approvals` with per-row `canDecide`, `claims`, `fraud`, `holds`, `config`, `accessReview` (+CSV), `failures`, `support`, `adjustmentAccounts`), `.reports` (`management`, `finance`, `agent`, `family`, `regulator`), `.audit` (`walletTimeline`, `verifyChain`); `ops.run(actor, cmd, input)`. HTTP: `apps/api/src/admin-routes.ts` (`/admin/*`, staff+MFA only). Tests: `createOpsHarness()` from `@chema/ops/testing` (= WhatsApp harness + `ops`).
- P09 smoke on 2026-11-11 against real Postgres 16: migration 0017 applied; `pnpm staff:enroll` bootstrapped two Fidelity admins; over HTTP: staff login (password + TOTP), `/admin/me`, config view (44 flags), privileged enrolment request → self-check 403 → second admin approves → enrolled, access-review CSV, management KPIs (percentile queries run on PG16), chain verify OK; CORS preflight from :3001 allowed.
- Portal pages are client components with no unit tests; their behaviour rests on the API tests (`admin-routes.test.ts`, `ops.test.ts`). `next build` runs in CI.
- WhatsApp (P08): `WhatsAppService` (`@chema/whatsapp`): `receiveWebhook(provider, headers, raw)`, `process(inboundId)` (worker topic `whatsapp.inbound`), `processPending` (worker loop), `describe/startOtp/confirm/open` (hand-off page), `failedDeliveries`, `conversationFor(phone)`. Tests: `createWhatsAppHarness()` from `@chema/whatsapp/testing` (payout harness + simulator; `t.say(phone, text)` walks the whole pipeline and returns the reply, `t.signIn(phone)`, `t.tokenFor(phone)`, `t.pumpWa()`). Every contribution harness now has `t.whatsapp` (SimulatorProvider) wired as the WHATSAPP sender.
- `pnpm wa:sim` = interactive in-process simulator (PGlite, mocks; `/wallet`, `/code`, `/pay`, `/as`); `pnpm wa:sim --demo` prints the full create-draft → contribute → receipt → payout-hand-off transcript. Dev tool only (imports test harnesses).
- Running stack: API serves `POST /webhooks/whatsapp/simulator` (set `CHEMA_WA_SIM_SECRET` ≥ 16 chars in BOTH api and worker, else per-process); `CHEMA_WA_SIM_OUTBOX=<file>` makes the worker append sent WhatsApp messages there. Web page `/h#token` built (Gaps UI).
- New state change = a `Command {name, resolve, run}` run through `core.bus.execute`. Add its action to `ACTIONS` + `MATRIX` (`packages/core/src/authz/matrix.ts`) AND to the independent `EXPECTED` table in `matrix.test.ts` (the test fails if either is missing). Step-up actions: `STEP_UP_ACTIONS`; maker→checker pairs: `CHECKER_ACTION`.
- Maker-checker: in the maker command call `createApproval(tx, actor, {action, subject…, payload})`; the checker runs `decideApproval`; the maker then executes with `consumeApproval(tx, actor, id, {…same payload})`. `requiresDual(action, amount, threshold)` says whether a checker is needed. Escalation for an unavailable approver is NOT built (P07).
- Inside a bus handler/transaction never touch `db` directly or call a service that does (PGlite has one connection ⇒ deadlock; pg would read outside the tx). Use the `tx`, e.g. `flags.getIn(tx, key)`.
- SQL trap: `SELECT seq::text AS seq … ORDER BY seq` sorts as TEXT ('10' < '2'). Qualify the column (`ORDER BY audit_log.seq`). This was a real bug here.
- Audit: `pnpm audit:verify [--anchors <file>]` (exit 1 + first bad seq). Detects edits, deletions, forks; with `--anchors` (worker-written JSONL, `CHEMA_AUDIT_ANCHOR_FILE`) also truncation of the newest rows and consistent tail rewrites.
- Tests: `createHarness()` from `@chema/core/testing` = PGlite + real services + mock OTP/blobs + controllable clock (`h.customer()`, `h.staff(role)`, `h.grantRole`, `h.assign`, `h.advance(ms)`).
- Outbox: `enqueueOutbox(tx, topic, payload)` in the producer's tx; topics so far `document.scan`, `document.purge`; handlers live in `apps/api/src/worker.ts` (`pnpm dev:worker`, compose service `worker`) and must be idempotent. The BullMQ test only runs with `REDIS_URL` set.
- `auth_session.device_ref` binds the session (staff always, customers with `security.bind_customer_device`); every API `authenticate` call passes `deviceOf(req)` (`apps/api/src/session.ts`). Rate limits: `apps/api/src/security.ts` (Redis store with `REDIS_URL`).
- Ledger (P02): `@chema/ledger` — `bootstrapWalletAccounts`, `ensureGroupAccount`, `ensureSystemAccount`, `post`, `reverse`, `reserve`, `release`, `placeHold`, `releaseHold`, `getBalances`, `getStatement`, `lockWallet`. Contribution = DR `SYS:PROVIDER_CLEARING:<RAIL>` / CR `W:COMMUNITY` (+ CR `SYS:FEES`); payout = `reserve` → (approvals) → `post({kind:'PAYOUT', reservationId})` DR wallet / CR `SYS:PAYOUT_CLEARING:<RAIL>`; failed request ⇒ `release`.
- P07/P09: wrap `reserve/release/placeHold/releaseHold/reverse` and ADJUSTMENT posts in bus commands (matrix actions + maker-checker for `ledger.adjust`, hold release). The ledger checks books, not people.
- Ledger tests: `@chema/ledger/testing` (`inTx`, `seedSystem`, `seedWallet`, `creditWallet`). `inTx` bypasses the bus — tests only. Model-based property suite: `ledger.property.test.ts` (fast-check, 100 runs × ≤40 ops). For real concurrency: `docker compose up -d postgres` then `CHEMA_TEST_DATABASE_URL=postgres://chema:change-me@localhost:55432/chema pnpm vitest run packages/ledger`; `realPgTestDb()` in `@chema/shared/testing` creates + drops a throwaway database.
- Ledger SQL: never `UPDATE`/`DELETE` ledger rows; corrections are `reverse()` or a new journal. Insert all entries of a journal in one statement or the seal trigger rejects them.
- New migrations: `db/migrations/NNNN_snake.sql`, contiguous numbers (the next one is noted above); never edit an applied file (checksum fails hard). `.gitattributes` forces LF.
- Vitest capped at 2 workers (RAM). pino `formatters.log` runs before serializers: never deep-walk class instances there.
- Ports: api 7600, postgres 55432, redis 56379.
- Payments (P03): channels call `PaymentService` (`@chema/payments`) only: `listRails`, `initiate`, `view`, `receipt`, `receiveWebhook`, `processEvent` (worker), `pollDue` (worker loop), `requestRefund`, `runRecon`, `listExceptions`, `balances` (fills `pending`). Tests: `createPaymentsHarness(flags, {db?})` from `@chema/payments/testing` (mock rails on the harness clock, `t.newWallet()` opens the gate, `t.deliver(rail)` = webhook + worker).
- P07 owns: dispute/case workflow on `case_record` (stub), exception resolution + hold release with maker-checker, refunds of partly spent wallets (D11), payouts via `adapter.payout` (interface only so far).
- Mock rails (`@chema/providers`): `MockRail.scenario` switches + driver methods `succeed/fail/expire/openDispute/chargeback/winDispute/addSettlementRow/takeWebhooks`. Callbacks are signed when due, so advancing the clock past the window makes queued ones stale.
- Wallet (P04): `walletCommands(deps)` from `@chema/wallet` = `createDraft view addEvidence submit appeal assign queue decide suspend unsuspend report reviewFlag`. Public reads (no bus): `publicWalletView`, `publicWalletQr`, `loadPublicWallet` (404 unless ACTIVE). Gate: `verifiedWalletGate`. Tests: `createWalletHarness()` from `@chema/wallet/testing` (`t.draft`, `t.fullEvidence`, `t.verifier`, `t.assignVerifier`, `t.activeWallet()` → ACTIVE wallet + slug; `ALL_PASS` checklist).
- Any new table with `wallet_id` needs an FK to `wallet(id)`. Tests below the wallet package create the row with `insertTestWallet(q, id)`.
- P05 builds on: `/public/wallets/:slug` (extend the view under `wallet.privacy`), the `/w/:slug` page in apps/web (share links already point there), photo + consent, tribute wall. Contributions already pass the gate for ACTIVE wallets.
- P06: `fidelity_link` table exists (stub: policy_no/national_id, route_status UNSET, claim_status_mirror NONE), one row per wallet. Verification never reads it; keep it that way.
- P07: wallet ACTIVE → CLOSING → CLOSED transitions exist in `wallet_guard` but have no command yet. A mandate is approved with the case (`mandate.approved_at`): "no mandate ⇒ no payouts" should check it. `wallet.replace_admin` will need a migration, because `admin_person` is immutable in `wallet_guard`.
- P08/P09: wallet outbox topics (`WALLET_TOPICS`) are logged-only in the worker. Real notifications, the fraud-case workflow and the report queue UI come later.
- Local end to end: `docker compose up -d postgres redis`, `pnpm db:migrate`, then run the API with `CHEMA_DEV_OTP_FILE=.data/dev-otp.log` plus the worker (it scans uploads; submit needs CLEAN scans), and `pnpm --filter @chema/web dev`. `NEXT_PUBLIC_API_URL` is inlined at build time. Staff accounts still need code (`StaffAuthService.enroll`): no seed CLI until P09. This full flow was run on 2026-11-10 against real Postgres + Redis + worker + `next start`: OTP login, draft, 3 uploads, scan, submit, assign, decide, public page/QR/badge, payment 201, suspend ⇒ 404, CORS 204, audit chain OK.
- Re-running with the same deceased name/date/location creates DUPLICATE_DECEASED flags, and approval then waits for a human review. That is intended.
- Contributions (P05): channels call `ContributionService` (`@chema/contributions`): `contribute`, `quote`, `view`, `reissueReceipt`, `removeTribute`, `appealTribute`, `settle` (worker), `page`, `total`, `tributes`, `photoDocument`; bus commands in `.commands` (listMine, moderationQueue, moderate, viewPrivacy, updatePrivacy, setPhoto, createGroup). Tests: `createContributionHarness()` from `@chema/contributions/testing` (real verification + mock rails + `verifiedWalletGate`; `t.publicWallet(privacy?, target?)`, `t.guest()`, `t.input(slug)`, `t.deliver(rail)`, `t.pump()` = outbox relay + worker handlers, `t.sms`/`t.email` mock senders).
- P08 WhatsApp: contribute via `ContributionService.contribute` with a PUBLIC actor (channel WHATSAPP) or the customer; receipt lookup = `listMine` (customer) or the signed link. Notifications: add a WhatsApp `ChannelSender` and channel value (migration widens the CHECK).
- P07: payouts raise `usage.paidOut` (from `getBalances().paid`), not lower `raised`. Refunds/chargebacks lower `raised`. A refunded contribution's tribute stays VISIBLE (not decided).
- P09: notification DEAD rows and the tribute review queue need admin screens; `contribution.*`, `tribute.flagged`, `target.reached` outbox topics are logged only.
- P05 was not smoke-run against real Postgres + Redis + `next start` (P04 was); tests run on PGlite + inject. First thing to do when the stack is up.
- Claims (P06): channels call `ClaimsService` (`@chema/fidelity`): `lookupPolicy`, `linkClaim`, `submitEvidence`, `view`, `funds`, `unblockRoute`, `receiveWebhook`, `processEvent` (worker), `deliverDue`/`pollDue` (worker loop), `runRecon`. Tests: `createFidelityHarness()` from `@chema/fidelity/testing` (contributions harness + `MockFidelity`; `t.claimCase(scenario)`, `t.linkedCase(scenario)`, `t.deliverFidelity()`, `t.contributePaid(slug)`; drive Fidelity with `fidelity.approve/decline/setStatus/routeTo/pay`, outage with `fidelity.down = true`).
- P07: benefit payouts must spend only `W:FIDELITY_BENEFIT`, only to `fidelity_link.approved_recipient`, only while no SOURCE hold applies; the payout journal is PAYOUT (debit) so the benefit rules allow it. `claim.decide` stays in the matrix but nothing in Chema uses it (Fidelity decides).
- P08/P09: claim topics (`CLAIM_TOPICS`) are logged only by the worker; DEAD `fidelity_request` rows, BENEFICIARY_MISMATCH cases and BENEFIT_* recon exceptions need admin screens. The unblock route is API-only (`POST /wallets/:id/claim/route/unblock`); the approval checker uses the existing approval decide path.
- P06: `CHEMA_FIDELITY_WEBHOOK_SECRET` (≥16 chars) sets the mock callback secret; otherwise per process. Migration 0014 was applied to real Postgres 16 and the real-PG ledger/payments/wallet concurrency suites passed on 2026-11-10; the claim flow itself ran on PGlite + inject only.
- Payouts (P07): channels call `PayoutService` (`@chema/payouts`): `addPayee`, `verifyPayee`, `decide` (checker; advances payouts/payees), `escalateApproval`, `requestPayout`, `submit`, `poll`, `processEvent` (worker, topic `payout.event`), `runDue` (worker loop), `sweep` (worker loop), and `run(actor, cmd, input, stepUp?)` for `payees.*`, `payouts.*` (cancel/override/view/list), `governance.*` (open/assign/update/resolve/view/listForWallet/queue/holdPlace/holdRelease), `mandate.*` (request/verify/execute/get), `closure.*` (start/check/finalise/thank/statements). HTTP: `apps/api/src/payout-routes.ts` (`POST /approvals/:id/decision` is the generic checker route). Tests: `createPayoutHarness()` from `@chema/payouts/testing` (Fidelity harness + PayoutService; `t.stepUp`, `t.approver`, `t.activePayee`, `t.fundedWallet`, `t.requestPayout`, `t.deliverPayouts`; drive the provider with `ecocash.payoutSucceed/payoutFail/payoutReverse`, `scenario.payoutTimeout/payoutReject/outage`, names via `ecocash.accountNames`).
- P08 WhatsApp: payout request / approve / escalate and the closure one-tap go through `PayoutService` with step-up (OTP over WhatsApp) — never collect anything in chat beyond the OTP flow already in core.
