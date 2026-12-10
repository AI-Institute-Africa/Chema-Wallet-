// AML/CFT monitoring (proposal §15 "transaction monitoring, suspicious activity
// escalation, sanctions handling"). Deterministic rules over the ledger-side
// records open review alerts; nothing here holds, blocks or refunds money.
// Thresholds are Compliance/MLRO decisions (D01): a rule whose threshold flag
// is unset does not run. Alerts carry ids and numbers only (no names, phones).
// A person dismisses an alert with a reason, or escalates it to the MLRO with
// the external reference of whatever report the MLRO files: Chema files nothing.
import { ConflictError, NotFoundError, SYSTEM_ACTOR, ValidationError, type Actor, type Command, type CommandBus, type FlagService } from '@chema/core';
import type { Queryable, SqlClient } from '@chema/shared';
import { isUuid, note } from './util';

export const AML_RULES = ['PAYER_VELOCITY', 'STRUCTURING', 'LARGE_CONTRIBUTION', 'PAYEE_FAN_IN', 'SANCTIONS_POSSIBLE_MATCH'] as const;
export type AmlRule = (typeof AML_RULES)[number];
export const AML_DISMISS_REASONS = ['EXPLAINED_BY_FAMILY_EVENT', 'KNOWN_GROUP_COLLECTION', 'FALSE_MATCH', 'DUPLICATE_ALERT', 'OTHER'] as const;
export type AmlDismissReason = (typeof AML_DISMISS_REASONS)[number];

/** Look-back for the rules; re-running is idempotent (dedupe keys). */
const WINDOW_HOURS = 48;

// ── Name screening provider (sanctions / PEP lists) ─────────────────────────

export type ScreeningResult = 'CLEAR' | 'POSSIBLE_MATCH';

export interface SanctionsScreener {
  /** Provider label stored with each result; 'none' when nothing is configured. */
  readonly name: string;
  readonly configured: boolean;
  /** Throws when the provider cannot answer (the subject is retried next run). */
  screen(fullName: string): Promise<ScreeningResult>;
}

/** Default: no provider chosen yet. Screening is reported as not configured; no alerts. */
export class UnconfiguredScreener implements SanctionsScreener {
  readonly name = 'none';
  readonly configured = false;
  screen(): Promise<ScreeningResult> {
    return Promise.reject(new Error('no screening provider configured'));
  }
}

const normName = (s: string) => s.normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z ]+/g, ' ').replace(/\s+/g, ' ').trim();

/**
 * Exact (normalised) name-list match. For tests and for a Compliance-supplied
 * internal watch list; a real sanctions/PEP provider replaces it (D01).
 */
export class ListScreener implements SanctionsScreener {
  readonly configured = true;
  private readonly names: Set<string>;
  constructor(names: readonly string[], readonly name = 'list') {
    this.names = new Set(names.map(normName));
  }
  screen(fullName: string): Promise<ScreeningResult> {
    return Promise.resolve(this.names.has(normName(fullName)) ? 'POSSIBLE_MATCH' : 'CLEAR');
  }
}

// ── Views ────────────────────────────────────────────────────────────────────

export interface AmlAlertView {
  id: string;
  rule: AmlRule;
  severity: 'HIGH' | 'MEDIUM' | 'LOW';
  walletId: string | null;
  subjectType: string;
  subjectRef: string;
  facts: Record<string, unknown>;
  status: 'OPEN' | 'DISMISSED' | 'ESCALATED';
  openedAt: string;
  decidedAt: string | null;
  reasonCode: string | null;
  externalRef: string | null;
}

interface AlertRow {
  id: string;
  rule: AmlRule;
  severity: AmlAlertView['severity'];
  wallet_id: string | null;
  subject_type: string;
  subject_ref: string;
  facts: Record<string, unknown>;
  status: AmlAlertView['status'];
  opened_at: Date;
  decided_at: Date | null;
  reason_code: string | null;
  external_ref: string | null;
}

const COLS = 'id, rule, severity, wallet_id, subject_type, subject_ref, facts, status, opened_at, decided_at, reason_code, external_ref';

function view(r: AlertRow): AmlAlertView {
  return {
    id: r.id,
    rule: r.rule,
    severity: r.severity,
    walletId: r.wallet_id,
    subjectType: r.subject_type,
    subjectRef: r.subject_ref,
    facts: r.facts,
    status: r.status,
    openedAt: new Date(r.opened_at).toISOString(),
    decidedAt: r.decided_at ? new Date(r.decided_at).toISOString() : null,
    reasonCode: r.reason_code,
    externalRef: r.external_ref,
  };
}

interface NewAlert {
  rule: AmlRule;
  severity: AmlAlertView['severity'];
  dedupeKey: string;
  walletId: string | null;
  subjectType: 'contribution' | 'payee' | 'payer';
  subjectRef: string;
  facts: Record<string, string | number>;
}

async function openAlert(q: Queryable, a: NewAlert, now: Date): Promise<boolean> {
  const { rows } = await q.query<{ id: string }>(
    `INSERT INTO aml_alert (rule, severity, dedupe_key, wallet_id, subject_type, subject_ref, facts, opened_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8) ON CONFLICT (dedupe_key) DO NOTHING RETURNING id`,
    [a.rule, a.severity, a.dedupeKey, a.walletId, a.subjectType, a.subjectRef, JSON.stringify(a.facts), now.toISOString()],
  );
  return rows.length > 0;
}

const day = (d: Date) => d.toISOString().slice(0, 10);

// ── Commands ─────────────────────────────────────────────────────────────────

export interface AmlDeps {
  flags: FlagService;
  clock: () => Date;
}

/** Run every configured rule over the look-back window (SYSTEM, worker). */
export function amlScan(deps: AmlDeps): Command<Record<string, never>, { opened: number; rulesRun: AmlRule[] }> {
  return {
    name: 'aml.scan',
    async resolve() {
      return { action: 'aml.scan', subject: { type: 'aml', id: 'scan' } };
    },
    async run(tx) {
      const now = deps.clock();
      const since = new Date(now.getTime() - WINDOW_HOURS * 3_600_000).toISOString();
      const rulesRun: AmlRule[] = [];
      let opened = 0;

      // Succeeded contributions in the window (amount as credited by the payment).
      const succeeded = `SELECT c.id, c.wallet_id, c.payer_phone_hash, coalesce(p.credited_gross_minor, p.gross_minor) AS amount_minor, p.currency, p.updated_at AS at
                           FROM contribution c JOIN payment p ON p.id = c.payment_id
                          WHERE p.state = 'SUCCEEDED' AND p.updated_at >= $1`;

      const velocity = await deps.flags.getIn(tx, 'aml.payer_velocity_count_24h');
      if (velocity !== null && velocity > 0) {
        rulesRun.push('PAYER_VELOCITY');
        const { rows } = await tx.query<{ payer_phone_hash: string; n: number; wallets: number; first_at: Date }>(
          `SELECT a.payer_phone_hash, count(*)::int AS n, count(DISTINCT a.wallet_id)::int AS wallets, min(a.at) AS first_at
             FROM (${succeeded}) a
            WHERE a.at >= $2::timestamptz - interval '24 hours'
            GROUP BY a.payer_phone_hash HAVING count(*) > $3`,
          [since, now.toISOString(), velocity],
        );
        for (const r of rows) {
          opened += Number(
            await openAlert(tx, {
              rule: 'PAYER_VELOCITY', severity: 'MEDIUM', dedupeKey: `velocity:${r.payer_phone_hash}:${day(now)}`,
              walletId: null, subjectType: 'payer', subjectRef: r.payer_phone_hash,
              facts: { contributions24h: r.n, wallets: r.wallets, threshold: velocity },
            }, now),
          );
        }
      }

      for (const [ccy, key] of [['USD', 'aml.large_contribution_minor.usd'], ['ZWG', 'aml.large_contribution_minor.zwg']] as const) {
        const limit = await deps.flags.getIn(tx, key);
        if (limit === null) continue;
        if (!rulesRun.includes('LARGE_CONTRIBUTION')) rulesRun.push('LARGE_CONTRIBUTION');
        const { rows } = await tx.query<{ id: string; wallet_id: string; amount_minor: string }>(
          `SELECT a.id, a.wallet_id, a.amount_minor::text FROM (${succeeded}) a WHERE a.currency = $2 AND a.amount_minor >= $3::bigint`,
          [since, ccy, limit.toString()],
        );
        for (const r of rows) {
          opened += Number(
            await openAlert(tx, {
              rule: 'LARGE_CONTRIBUTION', severity: 'MEDIUM', dedupeKey: `large:${r.id}`, walletId: r.wallet_id, subjectType: 'contribution', subjectRef: r.id,
              facts: { amountMinor: r.amount_minor, currency: ccy, thresholdMinor: limit.toString() },
            }, now),
          );
        }
      }

      const structuring = await deps.flags.getIn(tx, 'aml.structuring_count_24h');
      const ceiling = await deps.flags.getIn(tx, 'kyc.contributor_light_max_minor');
      if (structuring !== null && structuring > 0 && ceiling !== null && ceiling > 0n) {
        rulesRun.push('STRUCTURING');
        const floor = ceiling - ceiling / 10n; // within 10% below the light-KYC ceiling
        const { rows } = await tx.query<{ payer_phone_hash: string; n: number }>(
          `SELECT a.payer_phone_hash, count(*)::int AS n FROM (${succeeded}) a
            WHERE a.at >= $2::timestamptz - interval '24 hours' AND a.amount_minor >= $3::bigint AND a.amount_minor <= $4::bigint
            GROUP BY a.payer_phone_hash HAVING count(*) >= $5`,
          [since, now.toISOString(), floor.toString(), ceiling.toString(), structuring],
        );
        for (const r of rows) {
          opened += Number(
            await openAlert(tx, {
              rule: 'STRUCTURING', severity: 'HIGH', dedupeKey: `structuring:${r.payer_phone_hash}:${day(now)}`, walletId: null, subjectType: 'payer',
              subjectRef: r.payer_phone_hash, facts: { nearCeiling24h: r.n, ceilingMinor: ceiling.toString(), threshold: structuring },
            }, now),
          );
        }
      }

      const fanIn = await deps.flags.getIn(tx, 'aml.payee_fan_in_wallets');
      if (fanIn !== null && fanIn > 0) {
        rulesRun.push('PAYEE_FAN_IN');
        const { rows } = await tx.query<{ destination_hash: string; wallets: number; payee_id: string }>(
          `SELECT destination_hash, count(DISTINCT wallet_id)::int AS wallets, min(id::text) AS payee_id
             FROM payee WHERE status = 'ACTIVE' GROUP BY destination_hash HAVING count(DISTINCT wallet_id) >= $1`,
          [fanIn],
        );
        for (const r of rows) {
          opened += Number(
            await openAlert(tx, {
              rule: 'PAYEE_FAN_IN', severity: 'MEDIUM', dedupeKey: `fanin:${r.destination_hash}:${r.wallets}`, walletId: null, subjectType: 'payee',
              subjectRef: r.payee_id, facts: { wallets: r.wallets, threshold: fanIn },
            }, now),
          );
        }
      }
      return { result: { opened, rulesRun }, audit: { reasonCode: `AML_SCAN:${opened}` } };
    },
  };
}

/** Record one screening result (SYSTEM); a possible match opens a HIGH alert. */
export function amlRecordScreening(deps: AmlDeps): Command<
  { subjectType: 'contribution' | 'payee'; subjectId: string; walletId: string; result: ScreeningResult; provider: string },
  { recorded: boolean }
> {
  return {
    name: 'aml.record_screening',
    async resolve(_q, input) {
      return { action: 'aml.scan', subject: { type: input.subjectType, id: input.subjectId, walletId: input.walletId } };
    },
    async run(tx, input) {
      const now = deps.clock();
      const { rows } = await tx.query(
        `INSERT INTO aml_screening (subject_type, subject_id, result, provider, screened_at) VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT DO NOTHING RETURNING subject_id`,
        [input.subjectType, input.subjectId, input.result, input.provider, now.toISOString()],
      );
      if (rows.length && input.result === 'POSSIBLE_MATCH') {
        await openAlert(tx, {
          rule: 'SANCTIONS_POSSIBLE_MATCH', severity: 'HIGH', dedupeKey: `screen:${input.subjectType}:${input.subjectId}`, walletId: input.walletId,
          subjectType: input.subjectType, subjectRef: input.subjectId, facts: { provider: input.provider },
        }, now);
      }
      return { result: { recorded: rows.length > 0 }, audit: { reasonCode: `SCREENED_${input.result}` } };
    },
  };
}

export const amlQueue: Command<{ status?: 'OPEN' | 'DISMISSED' | 'ESCALATED' }, AmlAlertView[]> = {
  name: 'aml.queue',
  async resolve() {
    return { action: 'aml.queue', subject: { type: 'queue', id: 'aml' } };
  },
  async run(tx, input) {
    const status = input.status ?? 'OPEN';
    if (!['OPEN', 'DISMISSED', 'ESCALATED'].includes(status)) throw new ValidationError('bad status');
    const { rows } = await tx.query<AlertRow>(
      `SELECT ${COLS} FROM aml_alert WHERE status = $1
        ORDER BY CASE severity WHEN 'HIGH' THEN 0 WHEN 'MEDIUM' THEN 1 ELSE 2 END, opened_at, id LIMIT 200`,
      [status],
    );
    return { result: rows.map(view) };
  },
};

export function amlDecide(deps: AmlDeps): Command<
  { alertId: string; outcome: 'DISMISSED' | 'ESCALATED'; reasonCode: string; note: string; externalRef?: string },
  AmlAlertView
> {
  return {
    name: 'aml.decide',
    async resolve(q, input) {
      if (!isUuid(input.alertId)) throw new NotFoundError('aml_alert', String(input.alertId));
      const { rows } = await q.query<{ wallet_id: string | null }>('SELECT wallet_id FROM aml_alert WHERE id = $1', [input.alertId]);
      if (!rows[0]) throw new NotFoundError('aml_alert', input.alertId);
      return { action: 'aml.decide', subject: { type: 'aml_alert', id: input.alertId, ...(rows[0].wallet_id ? { walletId: rows[0].wallet_id } : {}) } };
    },
    async run(tx, input, ctx) {
      const text = note(input.note);
      let reason: string;
      if (input.outcome === 'DISMISSED') {
        if (!(AML_DISMISS_REASONS as readonly string[]).includes(input.reasonCode)) throw new ValidationError('bad dismiss reason');
        reason = input.reasonCode;
      } else if (input.outcome === 'ESCALATED') {
        const ref = (input.externalRef ?? '').trim();
        if (ref.length < 3 || ref.length > 128) throw new ValidationError('escalation needs the MLRO reference');
        reason = 'ESCALATED_TO_MLRO';
      } else {
        throw new ValidationError('bad outcome');
      }
      const { rows } = await tx.query<AlertRow>(
        `UPDATE aml_alert SET status = $2, decided_by = $3, decided_at = $4, reason_code = $5, note = $6, external_ref = $7
          WHERE id = $1 AND status = 'OPEN' RETURNING ${COLS}`,
        [input.alertId, input.outcome, ctx.actor.personId, deps.clock().toISOString(), reason, text,
          input.outcome === 'ESCALATED' ? (input.externalRef ?? '').trim() : null],
      );
      if (!rows[0]) throw new ConflictError('ALERT_ALREADY_DECIDED');
      return { result: view(rows[0]), audit: { reasonCode: reason } };
    },
  };
}

// ── Sweep (worker) ───────────────────────────────────────────────────────────

export interface AmlSweepDeps extends AmlDeps {
  db: SqlClient;
  bus: CommandBus;
  screener: SanctionsScreener;
  /** Opens the sealed payer name (ContributionService.payerName); none ⇒ payers are not screened. */
  payerName?: (contributionId: string) => Promise<string | null>;
}

export interface AmlSweepResult {
  opened: number;
  rulesRun: AmlRule[];
  screening: 'OFF' | 'NOT_CONFIGURED' | 'RAN';
  screened: number;
  unavailable: number;
}

/**
 * Rules in one transaction, then screening: names are read and sent to the
 * provider OUTSIDE any transaction, and each result is recorded by command.
 */
export async function amlSweep(d: AmlSweepDeps, actor: Actor = SYSTEM_ACTOR, limit = 100): Promise<AmlSweepResult> {
  const scan = await d.bus.execute(amlScan(d), {}, { actor });
  const out: AmlSweepResult = { ...scan, screening: 'OFF', screened: 0, unavailable: 0 };
  if (!(await d.flags.get('aml.sanctions_screening'))) return out;
  if (!d.screener.configured) return { ...out, screening: 'NOT_CONFIGURED' };
  out.screening = 'RAN';
  const record = amlRecordScreening(d);
  const since = new Date(d.clock().getTime() - 7 * 24 * 3_600_000).toISOString();

  const { rows: payees } = await d.db.query<{ id: string; wallet_id: string; holder_name: string }>(
    `SELECT p.id, p.wallet_id, p.holder_name FROM payee p
      WHERE p.created_at >= $1 AND NOT EXISTS (SELECT 1 FROM aml_screening s WHERE s.subject_type = 'payee' AND s.subject_id = p.id)
      ORDER BY p.created_at LIMIT $2`,
    [since, limit],
  );
  const subjects: { subjectType: 'contribution' | 'payee'; subjectId: string; walletId: string; name: () => Promise<string | null> }[] = payees.map((p) => ({
    subjectType: 'payee', subjectId: p.id, walletId: p.wallet_id, name: () => Promise.resolve(p.holder_name),
  }));
  if (d.payerName) {
    const opener = d.payerName;
    const { rows: contribs } = await d.db.query<{ id: string; wallet_id: string }>(
      `SELECT c.id, c.wallet_id FROM contribution c JOIN payment p ON p.id = c.payment_id
        WHERE p.state = 'SUCCEEDED' AND c.created_at >= $1
          AND NOT EXISTS (SELECT 1 FROM aml_screening s WHERE s.subject_type = 'contribution' AND s.subject_id = c.id)
        ORDER BY c.created_at LIMIT $2`,
      [since, limit],
    );
    for (const c of contribs) subjects.push({ subjectType: 'contribution', subjectId: c.id, walletId: c.wallet_id, name: () => opener(c.id) });
  }
  for (const s of subjects) {
    const name = await s.name();
    if (!name) continue;
    let result: ScreeningResult;
    try {
      result = await d.screener.screen(name);
    } catch {
      out.unavailable += 1; // retried on the next run (no result recorded)
      continue;
    }
    await d.bus.execute(record, { subjectType: s.subjectType, subjectId: s.subjectId, walletId: s.walletId, result, provider: d.screener.name }, { actor });
    out.screened += 1;
  }
  return out;
}
