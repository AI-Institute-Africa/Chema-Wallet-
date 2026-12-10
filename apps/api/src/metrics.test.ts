// /metrics: absent unless configured, bearer-only, route patterns not raw URLs.
import { migratedTestDb } from '@chema/shared/testing';
import { createLogger, type SqlClient } from '@chema/shared';
import type { FastifyBaseLogger } from 'fastify';
import { Writable } from 'node:stream';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from './app';

const logger = createLogger('silent', new Writable({ write: (_c, _e, cb) => cb() })) as FastifyBaseLogger;
const TOKEN = 'metrics-token-0123456789abcdef';
let db: SqlClient;
beforeAll(async () => {
  db = await migratedTestDb();
});
afterAll(async () => {
  await db.close();
});

describe('GET /metrics', () => {
  it('does not exist without a token configured', async () => {
    const res = await buildApp({ logger, db }).inject({ url: '/metrics' });
    expect(res.statusCode).toBe(404);
  });

  it('answers 404 to a missing or wrong bearer token', async () => {
    const app = buildApp({ logger, db, metricsToken: TOKEN });
    expect((await app.inject({ url: '/metrics' })).statusCode).toBe(404);
    expect((await app.inject({ url: '/metrics', headers: { authorization: `Bearer ${TOKEN}x` } })).statusCode).toBe(404);
  });

  it('counts by route pattern and reports backlog gauges', async () => {
    const app = buildApp({ logger, db, metricsToken: TOKEN });
    await app.inject({ url: '/health' });
    await app.inject({ url: '/nope/123e4567-e89b-12d3-a456-426614174000' });
    const res = await app.inject({ url: '/metrics', headers: { authorization: `Bearer ${TOKEN}` } });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toContain('text/plain');
    expect(res.body).toContain('chema_http_requests_total{method="GET",route="/health",status="2xx"} 1');
    expect(res.body).toContain('route="unmatched",status="4xx"');
    expect(res.body).not.toContain('123e4567');
    expect(res.body).toContain('chema_outbox_pending 0');
    expect(res.body).toContain('chema_aml_alerts_open 0');
    expect(res.body).toContain('chema_db_up 1');
  });
});
