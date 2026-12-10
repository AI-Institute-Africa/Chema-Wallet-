// pnpm i18n:export <sn|nd> [out.csv]   — CSV for translators (stdout without a file)
// pnpm i18n:import <sn|nd> <in.csv>    — validate and write src/i18n/<locale>.ts
// Exit 1 on any validation problem (nothing is written).
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { exportCsv, importCsv, renderCatalogue } from './csv';
import { catalogues } from './index';

const NAMES = { sn: 'Shona', nd: 'Ndebele' } as const;
const [cmd, locale, file] = process.argv.slice(2).filter((a) => a !== '--');
if ((cmd !== 'export' && cmd !== 'import') || (locale !== 'sn' && locale !== 'nd') || (cmd === 'import' && !file)) {
  console.error('usage: i18n:export <sn|nd> [out.csv] | i18n:import <sn|nd> <in.csv>');
  process.exit(2);
}

if (cmd === 'export') {
  const csv = exportCsv(catalogues[locale]);
  if (file) writeFileSync(file, `\uFEFF${csv}`, 'utf8');
  else process.stdout.write(csv);
} else {
  const r = importCsv(readFileSync(file as string, 'utf8'));
  if (r.errors.length) {
    for (const e of r.errors) console.error(e);
    console.error(`${r.errors.length} problem(s); nothing written.`);
    process.exit(1);
  }
  const target = join(dirname(fileURLToPath(import.meta.url)), `${locale}.ts`);
  writeFileSync(target, renderCatalogue(locale, NAMES[locale], r.catalogue), 'utf8');
  console.log(`wrote ${target}: ${Object.keys(r.catalogue).length} translated, ${r.untranslated} fall back to English`);
}
