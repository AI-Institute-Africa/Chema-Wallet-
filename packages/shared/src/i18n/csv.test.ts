import { describe, expect, it } from 'vitest';
import { en } from './en';
import { exportCsv, importCsv, parseCsv, renderCatalogue } from './csv';

describe('translator CSV round-trip', () => {
  it('exports every key and re-imports translations with placeholders intact', () => {
    const csv = exportCsv({});
    const rows = parseCsv(csv);
    expect(rows[0]).toEqual(['key', 'english', 'translation', 'placeholders', 'note']);
    expect(rows).toHaveLength(Object.keys(en).length + 1);
    const share = rows.find((r) => r[0] === 'share.message') as string[];
    expect(share[3]).toBe('{link} {name}');
    share[2] = 'Mhuri yemushakabvu {name}, "batsirai": {link}';
    const edited = rows.map((r) => r.map((c) => (/[",\n]/.test(c) ? `"${c.replace(/"/g, '""')}"` : c)).join(',')).join('\n');
    const r = importCsv(edited);
    expect(r.errors).toEqual([]);
    expect(r.catalogue['share.message']).toBe('Mhuri yemushakabvu {name}, "batsirai": {link}');
    expect(r.untranslated).toBe(Object.keys(en).length - 1);
  });

  it('refuses unknown keys, duplicates, stale English and placeholder drift', () => {
    const head = 'key,english,translation';
    const q = (s: string) => `"${s.replace(/"/g, '""')}"`;
    const r = importCsv([
      head,
      `nope.key,x,y`,
      `share.message,${q(en['share.message'])},{name} only`,
      `share.message,${q(en['share.message'])},{name} {link}`,
      `app.name,Old English,Chema`,
    ].join('\n'));
    expect(r.errors).toEqual([
      'line 2: unknown key nope.key',
      expect.stringContaining('line 3: share.message placeholders must be {link} {name}'),
      'line 4: duplicate key share.message',
      'line 5: English text for app.name has changed since export',
    ]);
  });

  it('renders a stable module', () => {
    expect(renderCatalogue('sn', 'Shona', { 'app.name': 'Chema Wallet' })).toContain('export const sn: Catalogue = {\n  "app.name": "Chema Wallet",\n};');
    expect(renderCatalogue('nd', 'Ndebele', {})).toContain('export const nd: Catalogue = {};');
  });
});
