// Demo mode, as told by the API: when sign-in returns a demo code (only with
// CHEMA_DEMO_OTP_CODE, refused in production) this browser session is a demo
// and forms may be pre-filled with sample details. Nothing here exists otherwise.
import type { DraftForm } from './api';

const KEY = 'chema.demo';

export function markDemo(on: boolean, storage: Pick<Storage, 'setItem' | 'removeItem'> | undefined = safeSession()): void {
  try {
    if (on) storage?.setItem(KEY, '1');
    else storage?.removeItem(KEY);
  } catch {
    // Storage unavailable: no pre-filling.
  }
}

export function isDemo(storage: Pick<Storage, 'getItem'> | undefined = safeSession()): boolean {
  try {
    return storage?.getItem(KEY) === '1';
  } catch {
    return false;
  }
}

function safeSession(): Storage | undefined {
  return typeof window === 'undefined' ? undefined : window.sessionStorage;
}

/** yyyy-mm-dd on the local calendar (what a date input holds). */
function day(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** Sample draft: death three days ago, funeral in four days. Every field stays editable. */
export function demoDraft(today: Date = new Date()): DraftForm {
  const shift = (days: number) => new Date(today.getFullYear(), today.getMonth(), today.getDate() + days);
  return {
    deceasedName: 'Tendai Moyo',
    dateOfDeath: day(shift(-3)),
    funeralDate: day(shift(4)),
    funeralLocation: 'Warren Park, Harare',
    familyContactPhone: '+263771234567',
    target: '1500',
    currency: 'USD',
    policyNo: '',
  };
}

/**
 * Sample details for the other family and contributor forms (demo sessions only).
 * Obviously made-up people and numbers; nothing that looks like a real provider or policy.
 */
export const DEMO_SAMPLES = {
  idCheck: { fullName: 'Rudo Moyo', idNumber: '63-123456-A-42' },
  evidence: { certNo: 'DC-2026-004512' },
  mandate: { phone: '+263773456789', reason: 'Tendai\'s brother Farai will help approve payments to the parlour.' },
  payee: { label: 'Funeral parlour', holder: 'Sample Funeral Services', rail: 'ECOCASH', destination: '+263772345678' },
  payout: { amount: '200', note: 'Deposit for the coffin' },
  supportCase: { summary: 'A contribution of USD 20 left my EcoCash wallet but is not on the wallet page yet.' },
  contribution: { payerPhone: '0771234567', payerName: 'Tatenda Ncube', tribute: 'Rest in peace, Sekuru. You were a light to all of us.' },
} as const;
