// Prometheus text metrics for operations (go-live: dashboards + alerts).
// Served only when CHEMA_METRICS_TOKEN is set, and only to a caller presenting
// it as a bearer token; otherwise the route answers 404 like any unknown path.
// Labels are low-cardinality on purpose: method, the route *pattern* (never the
// raw URL, which carries ids) and the status class. No personal data, no money.
import { timingSafeEqual } from 'node:crypto';
import type { SqlClient } from '@chema/shared';
import type { FastifyInstance } from 'fastify';

export interface MetricsOptions {
  /** Bearer token the scraper presents. Unset ⇒ /metrics does not exist. */
  token?: string | undefined;
  db?: SqlClient | undefined;
}

/** Backlog gauges read at scrape time. Each is a cheap count over an indexed predicate. */
const GAUGES: { name: string; help: string; sql: string }[] = [
  { name: 'chema_outbox_pending', help: 'Outbox events not yet dispatched.', sql: "SELECT count(*) AS v FROM outbox_event WHERE status = 'PENDING'" },
  { name: 'chema_outbox_failed', help: 'Outbox events that failed dispatch.', sql: "SELECT count(*) AS v FROM outbox_event WHERE status = 'FAILED'" },
  { name: 'chema_notifications_dead', help: 'Notifications that exhausted their retries.', sql: "SELECT count(*) AS v FROM notification WHERE status = 'DEAD'" },
  { name: 'chema_payments_pending_unknown', help: 'Payments whose provider outcome is still unknown.', sql: "SELECT count(*) AS v FROM payment WHERE state = 'PENDING_UNKNOWN'" },
  { name: 'chema_recon_exceptions_open', help: 'Unresolved reconciliation exceptions.', sql: 'SELECT count(*) AS v FROM recon_exception WHERE resolved_at IS NULL' },
  { name: 'chema_approvals_pending', help: 'Maker-checker approvals waiting for a checker.', sql: 'SELECT count(*) AS v FROM approval WHERE decision IS NULL AND consumed_at IS NULL' },
  { name: 'chema_aml_alerts_open', help: 'AML alerts waiting for review.', sql: "SELECT count(*) AS v FROM aml_alert WHERE status = 'OPEN'" },
  { name: 'chema_kyc_checks_pending', help: 'Contributor ID checks waiting for review.', sql: "SELECT count(*) AS v FROM kyc_check WHERE status = 'PENDING'" },
];

function tokenMatches(header: string | undefined, token: string): boolean {
  if (!header?.startsWith('Bearer ')) return false;
  const given = Buffer.from(header.slice(7));
  const want = Buffer.from(token);
  return given.length === want.length && timingSafeEqual(given, want);
}

const esc = (v: string) => v.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n');

export function registerMetrics(app: FastifyInstance, opts: MetricsOptions): void {
  const token = opts.token?.trim();
  if (!token) return;

  const started = Date.now();
  const requests = new Map<string, number>();
  const durations = new Map<string, { seconds: number; count: number }>();

  app.addHook('onResponse', async (req, reply) => {
    const route = req.routeOptions.url ?? 'unmatched';
    if (route === '/metrics') return;
    const cls = `${String(reply.statusCode).charAt(0)}xx`;
    const key = `method="${esc(req.method)}",route="${esc(route)}",status="${cls}"`;
    requests.set(key, (requests.get(key) ?? 0) + 1);
    const dkey = `method="${esc(req.method)}",route="${esc(route)}"`;
    const d = durations.get(dkey) ?? { seconds: 0, count: 0 };
    d.seconds += reply.elapsedTime / 1000;
    d.count += 1;
    durations.set(dkey, d);
  });

  app.get('/metrics', async (req, reply) => {
    if (!tokenMatches(req.headers.authorization, token)) return reply.code(404).send({ error: 'not_found' });
    const out: string[] = [];
    out.push('# HELP chema_process_uptime_seconds Seconds since this API process started.', '# TYPE chema_process_uptime_seconds gauge');
    out.push(`chema_process_uptime_seconds ${((Date.now() - started) / 1000).toFixed(0)}`);
    const mem = process.memoryUsage();
    out.push('# HELP chema_process_resident_memory_bytes Resident set size.', '# TYPE chema_process_resident_memory_bytes gauge');
    out.push(`chema_process_resident_memory_bytes ${mem.rss}`);
    out.push('# HELP chema_http_requests_total HTTP responses by route pattern and status class.', '# TYPE chema_http_requests_total counter');
    for (const [k, v] of requests) out.push(`chema_http_requests_total{${k}} ${v}`);
    out.push('# HELP chema_http_request_duration_seconds Time to respond, by route pattern.', '# TYPE chema_http_request_duration_seconds summary');
    for (const [k, d] of durations) {
      out.push(`chema_http_request_duration_seconds_sum{${k}} ${d.seconds.toFixed(6)}`);
      out.push(`chema_http_request_duration_seconds_count{${k}} ${d.count}`);
    }
    let dbUp = 0;
    if (opts.db) {
      for (const g of GAUGES) {
        try {
          const { rows } = await opts.db.query<{ v: string | number }>(g.sql);
          out.push(`# HELP ${g.name} ${g.help}`, `# TYPE ${g.name} gauge`, `${g.name} ${Number(rows[0]?.v ?? 0)}`);
          dbUp = 1;
        } catch (err) {
          req.log.warn({ err, metric: g.name }, 'metrics gauge query failed');
        }
      }
    }
    out.push('# HELP chema_db_up 1 if the database answered the last scrape.', '# TYPE chema_db_up gauge', `chema_db_up ${dbUp}`);
    return reply.type('text/plain; version=0.0.4').header('cache-control', 'no-store').send(`${out.join('\n')}\n`);
  });
}
