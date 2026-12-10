// Translator round-trip: export a locale as CSV (key, English, current
// translation, placeholders, note), import it back with strict checks, and
// render the catalogue file. Nothing here approves a translation: the written
// file goes through review like any code change (D15).
import { en, type MessageKey } from './en';
import { placeholdersOf, type Catalogue } from './index';

export const CSV_HEADER = ['key', 'english', 'translation', 'placeholders', 'note'] as const;

function cell(v: string): string {
  return /[",\n\r]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
}

/** Every English key, with the current translation (empty when none). */
export function exportCsv(current: Catalogue): string {
  const lines = [CSV_HEADER.join(',')];
  for (const key of Object.keys(en).sort() as MessageKey[]) {
    const english = en[key];
    const ph = placeholdersOf(english).map((p) => `{${p}}`).join(' ');
    lines.push([key, english, current[key] ?? '', ph, ''].map(cell).join(','));
  }
  return `${lines.join('\r\n')}\r\n`;
}

/** RFC 4180 parser (quoted fields, doubled quotes, CRLF or LF). */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  const src = text.replace(/^\uFEFF/, ''); // spreadsheet BOM
  for (let i = 0; i < src.length; i++) {
    const c = src[i] as string;
    if (quoted) {
      if (c === '"' && src[i + 1] === '"') {
        field += '"';
        i++;
      } else if (c === '"') quoted = false;
      else field += c;
      continue;
    }
    if (c === '"' && field === '') quoted = true;
    else if (c === ',') {
      row.push(field);
      field = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && src[i + 1] === '\n') i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else field += c;
  }
  if (quoted) throw new Error('CSV ends inside a quoted field');
  if (field !== '' || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((r) => r.some((f) => f.trim() !== ''));
}

export interface ImportResult {
  catalogue: Catalogue;
  /** Row-level problems; any problem means nothing should be written. */
  errors: string[];
  /** Keys with no translation (they keep falling back to English). */
  untranslated: number;
}

/** Strict import: known keys only, no duplicates, placeholders identical to English, English unchanged. */
export function importCsv(text: string): ImportResult {
  const rows = parseCsv(text);
  const errors: string[] = [];
  const header = rows.shift() ?? [];
  const col = (name: (typeof CSV_HEADER)[number]) => header.indexOf(name);
  if (col('key') < 0 || col('english') < 0 || col('translation') < 0) {
    return { catalogue: {}, errors: ['header must include key, english, translation'], untranslated: 0 };
  }
  const catalogue: Catalogue = {};
  const seen = new Set<string>();
  rows.forEach((r, i) => {
    const line = i + 2;
    const key = (r[col('key')] ?? '').trim();
    const english = r[col('english')] ?? '';
    const translation = (r[col('translation')] ?? '').trim();
    if (!(key in en)) return void errors.push(`line ${line}: unknown key ${key}`);
    if (seen.has(key)) return void errors.push(`line ${line}: duplicate key ${key}`);
    seen.add(key);
    const k = key as MessageKey;
    // Translated against stale English? Re-export and translate again.
    if (english !== en[k]) return void errors.push(`line ${line}: English text for ${key} has changed since export`);
    if (!translation) return;
    const want = placeholdersOf(en[k]).join(',');
    const got = placeholdersOf(translation).join(',');
    if (want !== got) return void errors.push(`line ${line}: ${key} placeholders must be {${want.split(',').join('} {')}} (got ${got ? `{${got.split(',').join('} {')}}` : 'none'})`);
    catalogue[k] = translation;
  });
  return { catalogue, errors, untranslated: Object.keys(en).length - Object.keys(catalogue).length };
}

/** The catalogue as a TypeScript module (sorted, stable diff). */
export function renderCatalogue(locale: string, name: string, catalogue: Catalogue): string {
  const body = (Object.keys(catalogue).sort() as MessageKey[]).map((k) => `  ${JSON.stringify(k)}: ${JSON.stringify(catalogue[k])},`).join('\n');
  return `// ${name} catalogue. Written by \`pnpm i18n:import ${locale} <file.csv>\` from a translator's
// CSV; reviewed in a pull request before merge (D15: approved translations only).
// Keys missing here fall back to English.
import type { Catalogue } from './index';

export const ${locale}: Catalogue = {${body ? `\n${body}\n` : ''}};
`;
}
