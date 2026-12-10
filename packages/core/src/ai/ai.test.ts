// AI seams: off ⇒ no-op even when a model is configured; outputs stay advisory.
import { afterEach, describe, expect, it } from 'vitest';
import { createHarness, type Harness } from '../test-support';
import { envVarFor } from '../flags/registry';
import { aiFeature, assertAdvisory, noopClaimTriage, noopExtractor, type ClaimTriage, type DocumentExtractor } from '.';

let h: Harness | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

const model = { name: 'test-ocr', version: '0.1' };
const fake: DocumentExtractor = {
  extract: async (d) => ({ advisory: true, model, documentClass: d.class, fields: { name: { value: 'Rudo Banda', confidence: 0.9 } }, flags: [] }),
};

describe('AI assist seams', () => {
  it('uses the no-op while the flag is off, even with a model wired', async () => {
    h = await createHarness();
    const x = await aiFeature(h.flags, h.db, 'ai.ocr', fake, noopExtractor);
    expect(await x.extract({ class: 'ID', contentType: 'image/png', data: Buffer.alloc(1) })).toBeNull();
    expect(await aiFeature(h.flags, h.db, 'ai.claim_triage', undefined, noopClaimTriage)).toBe(noopClaimTriage);
  });

  it('uses the model only when its own flag is on', async () => {
    h = await createHarness({ [envVarFor('ai.ocr')]: 'true' });
    const x = await aiFeature(h.flags, h.db, 'ai.ocr', fake, noopExtractor);
    expect((await x.extract({ class: 'ID', contentType: 'image/png', data: Buffer.alloc(1) }))?.fields['name']?.value).toBe('Rudo Banda');
  });

  it('refuses outputs that carry a decision or hide their model', async () => {
    const triage: ClaimTriage = {
      suggest: async () => ({ advisory: true, model, priority: 'HIGH', suggestedRoute: 'MANUAL_REVIEW', reasons: [], decision: 'DECLINE' }) as never,
    };
    expect(() => assertAdvisory(null)).not.toThrow();
    await expect(triage.suggest({ claimId: 'c', walletId: 'w', facts: {} }).then(assertAdvisory)).rejects.toThrow(/decision fields: decision/);
    expect(() => assertAdvisory({ advisory: true, model: { name: '', version: '' } })).toThrow(/name its model/);
  });
});
