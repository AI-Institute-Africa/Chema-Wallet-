// AML/CFT monitoring: rules open review alerts only; people decide (proposal §15).
import { ConflictError, ForbiddenError } from '@chema/core';
import { money } from '@chema/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { ListScreener, amlDecide, amlQueue } from './aml';
import { OpsService } from './service';
import { createOpsHarness, type OpsHarness } from './test-support';

let t: OpsHarness | undefined;
afterEach(async () => {
  await t?.close();
  t = undefined;
});

const ADMIN = { id: 'staff-aml-admin', role: 'FIDELITY_ADMIN', channel: 'ADMIN' } as const;

async function payFrom(t: OpsHarness, slug: string, phone: string, minor: bigint, name = 'Tino Moyo') {
  const r = await t.contributions.contribute(t.guest(), t.input(slug, { amount: money(minor, 'USD'), payerPhone: phone, payerName: name }));
  const { rows } = await t.h.db.query<{ provider_ref: string }>('SELECT provider_ref FROM payment WHERE id = $1', [r.payment.id]);
  t.ecocash.succeed(rows[0]?.provider_ref ?? '');
  await t.deliver(t.ecocash);
  await t.pump();
  return r.contributionId;
}

describe('AML monitoring', () => {
  it('unset thresholds ⇒ no rule runs and nothing is flagged', async () => {
    t = await createOpsHarness();
    const { slug } = await t.publicWallet();
    for (let i = 0; i < 4; i++) await payFrom(t, slug, '+263771000001', 50_00n);
    const r = await t.ops.amlSweep();
    expect(r).toMatchObject({ opened: 0, rulesRun: [], screening: 'OFF' });
  });

  it('velocity and large-contribution rules open alerts once, with no personal data', async () => {
    t = await createOpsHarness();
    await t.h.flags.set('aml.payer_velocity_count_24h', 2, ADMIN, 'MLRO set: more than 2 a day');
    await t.h.flags.set('aml.large_contribution_minor.usd', 500_00n, ADMIN, 'MLRO set: 500 USD and above');
    const { slug, walletId } = await t.publicWallet();
    for (let i = 0; i < 3; i++) await payFrom(t, slug, '+263771000002', 10_00n);
    const big = await payFrom(t, slug, '+263771000003', 600_00n);
    const r = await t.ops.amlSweep();
    expect(r.rulesRun).toEqual(['PAYER_VELOCITY', 'LARGE_CONTRIBUTION']);
    expect(r.opened).toBe(2);
    expect((await t.ops.amlSweep()).opened).toBe(0); // idempotent
    const ops = await t.h.staff('OPS_FINANCE');
    const open = await t.ops.run(ops.actor, amlQueue, {});
    expect(open.map((a) => a.rule).sort()).toEqual(['LARGE_CONTRIBUTION', 'PAYER_VELOCITY']);
    expect(open.find((a) => a.rule === 'LARGE_CONTRIBUTION')).toMatchObject({ subjectRef: big, walletId, facts: { amountMinor: '60000', currency: 'USD' } });
    expect(JSON.stringify(open)).not.toMatch(/\+2637|Tino/);
  });

  it('a person dismisses with a reason or escalates with the MLRO reference; a decision is final', async () => {
    t = await createOpsHarness();
    await t.h.flags.set('aml.large_contribution_minor.usd', 100_00n, ADMIN, 'MLRO set: 100 USD and above');
    const { slug } = await t.publicWallet();
    await payFrom(t, slug, '+263771000004', 200_00n);
    await payFrom(t, slug, '+263771000005', 300_00n);
    await t.ops.amlSweep();
    const ops = await t.h.staff('OPS_FINANCE');
    const [a, b] = await t.ops.run(ops.actor, amlQueue, {});
    const decide = amlDecide({ flags: t.h.flags, clock: t.h.now });
    const auditor = await t.h.staff('AUDITOR');
    await expect(t.ops.run(auditor.actor, decide, { alertId: a!.id, outcome: 'DISMISSED', reasonCode: 'OTHER', note: 'auditors only read alerts' })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(t.ops.run(ops.actor, decide, { alertId: a!.id, outcome: 'ESCALATED', reasonCode: 'X', note: 'Needs the MLRO to look at it' })).rejects.toThrow(/MLRO reference/);
    const d = await t.ops.run(ops.actor, decide, { alertId: a!.id, outcome: 'DISMISSED', reasonCode: 'EXPLAINED_BY_FAMILY_EVENT', note: 'Brother paying for the casket, confirmed by phone' });
    expect(d).toMatchObject({ status: 'DISMISSED', reasonCode: 'EXPLAINED_BY_FAMILY_EVENT' });
    const e = await t.ops.run(ops.actor, decide, { alertId: b!.id, outcome: 'ESCALATED', reasonCode: 'X', note: 'Unexplained source of funds', externalRef: 'MLRO-2026-0042' });
    expect(e).toMatchObject({ status: 'ESCALATED', externalRef: 'MLRO-2026-0042' });
    await expect(t.ops.run(ops.actor, decide, { alertId: a!.id, outcome: 'ESCALATED', reasonCode: 'X', note: 'changed my mind on this', externalRef: 'MLRO-1' })).rejects.toBeInstanceOf(ConflictError);
    await expect(t.h.db.query("UPDATE aml_alert SET status = 'OPEN' WHERE id = $1", [a!.id])).rejects.toThrow();
  });

  it('screening: off ⇒ nothing; on without a provider ⇒ reported; on with a provider ⇒ one result per subject', async () => {
    t = await createOpsHarness();
    const { slug } = await t.publicWallet();
    const hit = await payFrom(t, slug, '+263771000006', 10_00n, 'Listed Person');
    await payFrom(t, slug, '+263771000007', 10_00n, 'Rudo Banda');
    expect((await t.ops.amlSweep()).screening).toBe('OFF');
    await t.h.flags.set('aml.sanctions_screening', true, ADMIN, 'Compliance: screening on');
    expect((await t.ops.amlSweep()).screening).toBe('NOT_CONFIGURED');
    const ops = new OpsService(t.h, t.h.now, { screener: new ListScreener(['listed  PERSON']), payerName: (id) => t!.contributions.payerName(id) });
    const r = await ops.amlSweep();
    expect(r).toMatchObject({ screening: 'RAN', screened: 2 });
    expect((await ops.amlSweep()).screened).toBe(0);
    const staff = await t.h.staff('FIDELITY_ADMIN');
    const alerts = await ops.run(staff.actor, amlQueue, {});
    expect(alerts).toEqual([expect.objectContaining({ rule: 'SANCTIONS_POSSIBLE_MATCH', severity: 'HIGH', subjectRef: hit })]);
    // Nothing about the money changed: the contribution is still credited.
    const { rows } = await t.h.db.query<{ state: string }>('SELECT p.state FROM payment p JOIN contribution c ON c.payment_id = p.id WHERE c.id = $1', [hit]);
    expect(rows[0]?.state).toBe('SUCCEEDED');
  });
});
