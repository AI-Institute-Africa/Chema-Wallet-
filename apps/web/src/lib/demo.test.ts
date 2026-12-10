import { describe, expect, it } from 'vitest';
import { demoDraft, isDemo, markDemo } from './demo';

function memory() {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) };
}

describe('demo mode', () => {
  it('is off unless sign-in said so, and can be turned off again', () => {
    const s = memory();
    expect(isDemo(s)).toBe(false);
    markDemo(true, s);
    expect(isDemo(s)).toBe(true);
    markDemo(false, s);
    expect(isDemo(s)).toBe(false);
  });

  it('sample draft: death in the past, funeral after it, target as typed', () => {
    const d = demoDraft(new Date(2026, 11, 10));
    expect(d).toMatchObject({ dateOfDeath: '2026-12-07', funeralDate: '2026-12-14', target: '1500', currency: 'USD' });
    expect(demoDraft(new Date(2027, 0, 2)).dateOfDeath).toBe('2026-12-30'); // crosses the year
  });
});
