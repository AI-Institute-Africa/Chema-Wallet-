// Full contributor KYC: own submission, reviewer ≠ subject, decisions final, ID number never stored.
import { afterEach, describe, expect, it } from 'vitest';
import { ConflictError, ForbiddenError, NotFoundError } from '../errors';
import { createHarness, type Harness } from '../test-support';
import { SYSTEM_ACTOR } from '../authz/types';
import { hasFullKyc } from './service';
import { envVarFor } from '../flags/registry';

const ON = { [envVarFor('kyc.full_enabled')]: 'true' };

let h: Harness | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

const PNG = () => Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47]), Buffer.from(String(Math.random()))]);

describe('contributor KYC', () => {
  it('no ID is collected while the full tier is off', async () => {
    h = await createHarness();
    const me = await h.customer();
    const doc = await h.bus.execute(h.documents.upload, { class: 'ID', contentType: 'image/png', data: PNG() }, { actor: me.actor });
    await h.bus.execute(h.documents.applyScan, { documentId: doc.id }, { actor: SYSTEM_ACTOR });
    await expect(h.bus.execute(h.kyc.submit, { documentId: doc.id, idNumber: '63-123456A-42', fullName: 'Rudo Banda' }, { actor: me.actor })).rejects.toThrow(/KYC_NOT_OPEN/);
  });

  it('submit → review → approved; the ID number is only a keyed hash', async () => {
    h = await createHarness(ON);
    const kyc = h.kyc;
    const me = await h.customer();
    const doc = await h.bus.execute(h.documents.upload, { class: 'ID', contentType: 'image/png', data: PNG() }, { actor: me.actor });
    await expect(h.bus.execute(kyc.submit, { documentId: doc.id, idNumber: '63-123456A-42', fullName: 'Rudo Banda' }, { actor: me.actor })).rejects.toBeInstanceOf(ConflictError); // not scanned yet
    await h.bus.execute(h.documents.applyScan, { documentId: doc.id }, { actor: SYSTEM_ACTOR });
    const v = await h.bus.execute(kyc.submit, { documentId: doc.id, idNumber: '63-123456A-42', fullName: 'Rudo  Banda' }, { actor: me.actor });
    expect(v.status).toBe('PENDING');
    await expect(h.bus.execute(kyc.submit, { documentId: doc.id, idNumber: '63-123456A-42', fullName: 'Rudo Banda' }, { actor: me.actor })).rejects.toThrow(/CHECK_ALREADY_OPEN/);
    const { rows } = await h.db.query<{ id_number_hash: string }>('SELECT id_number_hash FROM kyc_check WHERE id = $1', [v.id]);
    expect(rows[0]?.id_number_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(rows)).not.toContain('123456');

    const other = await h.customer();
    await expect(h.bus.execute(kyc.queue, {}, { actor: other.actor })).rejects.toBeInstanceOf(ForbiddenError);
    const verifier = await h.staff('COMMUNITY_VERIFIER');
    const q = await h.bus.execute(kyc.queue, {}, { actor: verifier.actor });
    expect(q).toEqual([expect.objectContaining({ id: v.id, fullName: 'Rudo Banda', documentId: doc.id })]);
    const read = await h.bus.execute(h.documents.readKycDocument, { checkId: v.id }, { actor: verifier.actor });
    expect(read.contentType).toBe('image/png');
    await expect(h.bus.execute(kyc.decide, { checkId: v.id, outcome: 'APPROVED', reasonCode: 'ID_MISMATCH' }, { actor: verifier.actor })).rejects.toThrow(/fit outcome/);
    expect(await hasFullKyc(h.db, me.personId)).toBe(false);
    await h.bus.execute(kyc.decide, { checkId: v.id, outcome: 'APPROVED', reasonCode: 'ID_VERIFIED' }, { actor: verifier.actor });
    expect(await hasFullKyc(h.db, me.personId)).toBe(true);
    await expect(h.bus.execute(kyc.decide, { checkId: v.id, outcome: 'REJECTED', reasonCode: 'OTHER', note: 'second thoughts here' }, { actor: verifier.actor })).rejects.toThrow(/ALREADY_DECIDED/);
    expect((await h.bus.execute(kyc.mine, {}, { actor: me.actor })).map((c) => c.status)).toEqual(['APPROVED']);
  });

  it('only the person’s own unlinked ID document can be used', async () => {
    h = await createHarness(ON);
    const kyc = h.kyc;
    const a = await h.customer();
    const b = await h.customer();
    const doc = await h.bus.execute(h.documents.upload, { class: 'ID', contentType: 'image/png', data: PNG() }, { actor: a.actor });
    await h.bus.execute(h.documents.applyScan, { documentId: doc.id }, { actor: SYSTEM_ACTOR });
    await expect(h.bus.execute(kyc.submit, { documentId: doc.id, idNumber: '63-123456A-42', fullName: 'Not Mine' }, { actor: b.actor })).rejects.toBeInstanceOf(NotFoundError);
  });
});
