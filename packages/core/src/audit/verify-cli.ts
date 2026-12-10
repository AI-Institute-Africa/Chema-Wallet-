// `pnpm audit:verify [--anchors <file> | --anchors-s3]` — walks audit_log from genesis and
// checks the hash chain; with --anchors it also checks every externally
// anchored head (truncation of the newest rows, consistent rewrites).
// Exit 0 = intact, 1 = broken (prints first bad seq), 2 = usage/connection error.
import { createPgClient } from '@chema/shared';
import { FileAnchorSink, verifyChainWithAnchors } from './anchor';
import { s3AnchorSinkFromEnv } from './s3-anchor';
import { verifyChain } from './chain';

function parseArgs(argv: readonly string[]): { anchors?: string; s3?: boolean } | null {
  const out: { anchors?: string; s3?: boolean } = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--') continue;
    const next = argv[i + 1];
    if (a === '--anchors' && next && !next.startsWith('--')) {
      out.anchors = next;
      i += 1;
      continue;
    }
    if (a === '--anchors-s3') {
      out.s3 = true;
      continue;
    }
    return null;
  }
  return out;
}

const args = parseArgs(process.argv.slice(2));
const url = process.env['DATABASE_URL'];
if (!args) {
  console.error('usage: audit:verify [--anchors <anchor-file.jsonl> | --anchors-s3]  (--anchors-s3 reads CHEMA_AUDIT_S3_*)');
  process.exit(2);
}
if (!url) {
  console.error('DATABASE_URL is not set');
  process.exit(2);
}

const db = createPgClient(url, 1);
try {
  if (args.anchors || args.s3) {
    const sink = args.s3 ? s3AnchorSinkFromEnv(process.env) : new FileAnchorSink(args.anchors as string);
    if (!sink) throw new Error('--anchors-s3 needs CHEMA_AUDIT_S3_BUCKET (and region + credentials)');
    const anchors = await sink.readAll();
    const report = await verifyChainWithAnchors(db, anchors);
    if (report.ok) {
      console.log(`audit chain OK: ${report.count} rows, head ${report.head}; ${report.anchors} anchor(s) match`);
    } else {
      console.error(`audit chain BROKEN at seq ${report.seq}: ${report.problem} (${report.count} rows in the database chain)`);
      process.exitCode = 1;
    }
  } else {
    const report = await verifyChain(db);
    if (report.ok) {
      console.log(`audit chain OK: ${report.count} rows, head ${report.head} (no anchors checked: truncation of the newest rows is not detectable without --anchors)`);
    } else {
      console.error(`audit chain BROKEN at seq ${report.seq}: ${report.problem} (${report.count} rows verified before it)`);
      process.exitCode = 1;
    }
  }
} catch (err) {
  console.error('audit verify failed:', err instanceof Error ? err.message : err);
  process.exitCode = 2;
} finally {
  await db.close();
}
