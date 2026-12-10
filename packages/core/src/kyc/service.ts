// Full contributor KYC (proposal §15 "risk-based KYC tiers"). A signed-in
// customer submits an ID document they uploaded and their ID number; the
// number is kept only as a keyed hash. A verifier or Fidelity admin who is not
// that person decides. An APPROVED check lets the person contribute above the
// light-KYC ceiling only while `kyc.full_enabled` is on (contributions re-check).
import { createHmac } from 'node:crypto';
import type { Queryable } from '@chema/shared';
import type { Command } from '../command/bus';
import { ConflictError, NotFoundError, ValidationError } from '../errors';
import type { Secrets } from '../secrets';
import type { FlagService } from '../flags/service';

export const KYC_REASONS = ['ID_VERIFIED', 'ID_UNREADABLE', 'ID_MISMATCH', 'ID_EXPIRED', 'OTHER'] as const;
export type KycReason = (typeof KYC_REASONS)[number];
export type KycStatus = 'PENDING' | 'APPROVED' | 'REJECTED';

export interface KycView {
  id: string;
  status: KycStatus;
  submittedAt: string;
  decidedAt: string | null;
  reasonCode: KycReason | null;
}

export interface KycQueueItem extends KycView {
  personId: string;
  fullName: string;
  documentId: string;
}

interface Row {
  id: string;
  person_id: string;
  id_document: string;
  full_name: string;
  status: KycStatus;
  submitted_at: Date;
  decided_at: Date | null;
  reason_code: KycReason | null;
}

const COLS = 'id, person_id, id_document, full_name, status, submitted_at, decided_at, reason_code';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const view = (r: Row): KycView => ({
  id: r.id,
  status: r.status,
  submittedAt: new Date(r.submitted_at).toISOString(),
  decidedAt: r.decided_at ? new Date(r.decided_at).toISOString() : null,
  reasonCode: r.reason_code,
});

/** Keyed hash of a national ID number (normalised), never the number itself. */
export function kycIdHash(dataKey: Buffer, idNumber: string): string {
  const key = createHmac('sha256', dataKey).update('chema:kyc-id:v1').digest();
  return createHmac('sha256', key).update(idNumber.toUpperCase().replace(/[^A-Z0-9]/g, ''), 'utf8').digest('hex');
}

/** True when the person has an APPROVED full KYC check (contributions use this). */
export async function hasFullKyc(q: Queryable, personId: string): Promise<boolean> {
  const { rows } = await q.query("SELECT 1 FROM kyc_check WHERE person_id = $1 AND status = 'APPROVED' LIMIT 1", [personId]);
  return rows.length > 0;
}

export function kycCommands(deps: { secrets: Secrets; flags: Pick<FlagService, 'getIn'>; clock?: () => Date }) {
  const clock = deps.clock ?? (() => new Date());

  const submit: Command<{ documentId: string; idNumber: string; fullName: string }, KycView> = {
    name: 'kyc.submit',
    async resolve(_q, _input, actor) {
      return { action: 'kyc.submit', subject: { type: 'person', id: actor.personId, ownerPersonId: actor.personId } };
    },
    async run(tx, input, ctx) {
      // Data minimisation: no ID documents are collected while the full tier is off.
      if ((await deps.flags.getIn(tx, 'kyc.full_enabled')) !== true) throw new ConflictError('KYC_NOT_OPEN');
      const fullName = (input.fullName ?? '').replace(/\s+/g, ' ').trim();
      const idNumber = (input.idNumber ?? '').trim();
      if (fullName.length < 2 || fullName.length > 120) throw new ValidationError('full name 2–120 characters');
      if (!/^[A-Za-z0-9 -]{5,30}$/.test(idNumber)) throw new ValidationError('ID number looks wrong');
      if (!UUID.test(String(input.documentId))) throw new NotFoundError('document', String(input.documentId));
      const { rows: docs } = await tx.query<{ class: string; owner_person: string; linked_wallet: string | null; malware_scan: string | null }>(
        'SELECT class, owner_person, linked_wallet, malware_scan FROM document WHERE id = $1 AND deleted_at IS NULL',
        [input.documentId],
      );
      const d = docs[0];
      // Only the person's own, unlinked ID document; it must have passed the scan.
      if (!d || d.owner_person !== ctx.actor.personId || d.linked_wallet !== null || d.class !== 'ID') throw new NotFoundError('document', input.documentId);
      if (d.malware_scan !== 'CLEAN') throw new ConflictError('DOCUMENT_NOT_CLEAN');
      try {
        const { rows } = await tx.query<Row>(
          `INSERT INTO kyc_check (person_id, id_document, id_number_hash, full_name, submitted_at) VALUES ($1, $2, $3, $4, $5) RETURNING ${COLS}`,
          [ctx.actor.personId, input.documentId, kycIdHash(deps.secrets.dataKey, idNumber), fullName, clock().toISOString()],
        );
        const row = rows[0] as Row;
        return { result: view(row), audit: { subjectId: row.id } };
      } catch (err) {
        if (String((err as Error).message).includes('kyc_check_open')) throw new ConflictError('CHECK_ALREADY_OPEN');
        throw err;
      }
    },
  };

  const mine: Command<Record<string, never>, KycView[]> = {
    name: 'kyc.view_own',
    async resolve(_q, _input, actor) {
      return { action: 'kyc.view_own', subject: { type: 'person', id: actor.personId, ownerPersonId: actor.personId } };
    },
    async run(tx, _input, ctx) {
      const { rows } = await tx.query<Row>(`SELECT ${COLS} FROM kyc_check WHERE person_id = $1 ORDER BY submitted_at DESC LIMIT 10`, [ctx.actor.personId]);
      return { result: rows.map(view) };
    },
  };

  const queue: Command<Record<string, never>, KycQueueItem[]> = {
    name: 'kyc.queue',
    async resolve() {
      return { action: 'kyc.queue', subject: { type: 'queue', id: 'kyc' } };
    },
    async run(tx) {
      const { rows } = await tx.query<Row>(`SELECT ${COLS} FROM kyc_check WHERE status = 'PENDING' ORDER BY submitted_at, id LIMIT 200`);
      return { result: rows.map((r) => ({ ...view(r), personId: r.person_id, fullName: r.full_name, documentId: r.id_document })) };
    },
  };

  const decide: Command<{ checkId: string; outcome: 'APPROVED' | 'REJECTED'; reasonCode: KycReason; note?: string }, KycView> = {
    name: 'kyc.decide',
    async resolve(q, input) {
      if (!UUID.test(String(input.checkId))) throw new NotFoundError('kyc_check', String(input.checkId));
      const { rows } = await q.query<{ person_id: string }>('SELECT person_id FROM kyc_check WHERE id = $1', [input.checkId]);
      if (!rows[0]) throw new NotFoundError('kyc_check', input.checkId);
      return { action: 'kyc.decide', subject: { type: 'kyc_check', id: input.checkId, ownerPersonId: rows[0].person_id } };
    },
    async guard(q, input, actor) {
      const { rows } = await q.query<{ person_id: string }>('SELECT person_id FROM kyc_check WHERE id = $1', [input.checkId]);
      return rows[0]?.person_id === actor.personId ? 'REVIEWER_IS_SUBJECT' : null;
    },
    async run(tx, input, ctx) {
      if (input.outcome !== 'APPROVED' && input.outcome !== 'REJECTED') throw new ValidationError('bad outcome');
      if (!(KYC_REASONS as readonly string[]).includes(input.reasonCode)) throw new ValidationError('bad reason code');
      if ((input.outcome === 'APPROVED') !== (input.reasonCode === 'ID_VERIFIED')) throw new ValidationError('reason code does not fit outcome');
      const text = (input.note ?? '').trim();
      if (input.outcome === 'REJECTED' && text.length < 10) throw new ValidationError('a rejection needs a note');
      const { rows } = await tx.query<Row>(
        `UPDATE kyc_check SET status = $2, reviewer = $3, decided_at = $4, reason_code = $5, note = $6
          WHERE id = $1 AND status = 'PENDING' RETURNING ${COLS}`,
        [input.checkId, input.outcome, ctx.actor.personId, clock().toISOString(), input.reasonCode, text || null],
      );
      if (!rows[0]) throw new ConflictError('ALREADY_DECIDED');
      return { result: view(rows[0]), audit: { reasonCode: input.reasonCode } };
    },
  };

  return { submit, mine, queue, decide };
}
