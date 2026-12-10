// AI assist seams (docs/11). Every feature is an interface with a no-op default
// and its own `ai.*` flag (default off). Outputs are ADVISORY: they carry no
// decision fields, and nothing in core reads them to change money or state.
// Humans decide; deterministic services re-validate. See docs/ai-register.md.
import type { Queryable } from '@chema/shared';
import type { FlagKey } from '../flags/registry';

/** Model provenance, recorded with every suggestion (governance: model/version). */
export interface ModelInfo {
  name: string;
  version: string;
}

interface Advisory {
  advisory: true;
  model: ModelInfo;
}

// ── OCR / extraction (ai.ocr) ────────────────────────────────────────────────
export interface ExtractedField {
  value: string;
  /** 0..1; below the reviewer's threshold the field is shown as "check by hand". */
  confidence: number;
}

export interface Extraction extends Advisory {
  documentClass: string;
  fields: Record<string, ExtractedField>;
  /** Things a reviewer should look at (e.g. "name differs from draft"). Never a verdict. */
  flags: string[];
}

export interface DocumentExtractor {
  extract(doc: { class: string; contentType: string; data: Buffer }): Promise<Extraction | null>;
}

// ── Claim triage (ai.claim_triage) ───────────────────────────────────────────
export interface TriageSuggestion extends Advisory {
  /** Queue ordering hint only. */
  priority: 'HIGH' | 'NORMAL' | 'LOW';
  /** A suggestion for the officer; Fidelity's rules or an officer decide. */
  suggestedRoute: 'STRAIGHT_THROUGH_CANDIDATE' | 'MANUAL_REVIEW';
  reasons: string[];
}

export interface ClaimTriage {
  suggest(claim: { claimId: string; walletId: string; facts: Record<string, unknown> }): Promise<TriageSuggestion | null>;
}

// ── Assistant (ai.assistant) ─────────────────────────────────────────────────
export interface AssistantAnswer extends Advisory {
  /** Answer text drawn only from approved content; `source` names it. */
  text: string;
  source: string;
  /** True when the assistant should hand over to a person (distress, complaint, fraud, unsure). */
  handOff: boolean;
}

export interface Assistant {
  answer(question: string, locale: string): Promise<AssistantAnswer | null>;
}

// ── No-op defaults: production until a model is registered and approved ─────
export const noopExtractor: DocumentExtractor = { extract: async () => null };
export const noopClaimTriage: ClaimTriage = { suggest: async () => null };
export const noopAssistant: Assistant = { answer: async () => null };

/** Fields an AI output must never carry: these are human or rule decisions. */
const DECISION_FIELDS = ['decision', 'outcome', 'approved', 'declined', 'status', 'amount', 'amountMinor', 'block', 'hold'];

/** Reject an implementation's output that tries to carry a decision (defence in depth). */
export function assertAdvisory<T extends Advisory>(out: T | null): T | null {
  if (out === null) return null;
  if (out.advisory !== true || !out.model?.name || !out.model.version) throw new Error('AI output must be advisory and name its model');
  const bad = Object.keys(out).filter((k) => DECISION_FIELDS.includes(k));
  if (bad.length) throw new Error(`AI output carries decision fields: ${bad.join(', ')}`);
  return out;
}

type FlagReader = { getIn(q: Queryable, key: FlagKey): Promise<unknown> };

/**
 * The implementation to use right now: the configured one only while its flag is
 * on, else the no-op. Callers treat `null` results as "no suggestion".
 */
export async function aiFeature<T>(flags: FlagReader, q: Queryable, key: 'ai.ocr' | 'ai.claim_triage' | 'ai.assistant', impl: T | undefined, noop: T): Promise<T> {
  if (!impl) return noop;
  return (await flags.getIn(q, key)) === true ? impl : noop;
}
