// Staff OIDC sign-in (D14). Registered only when CHEMA_OIDC_* is configured;
// each call also re-checks the `staff.sso_enabled` flag. The portal sends the
// browser to `url`, then posts the IdP's code + state back from its callback.
import type { StaffSsoService } from '@chema/core';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { deviceOf } from './session';

export function registerSsoRoutes(app: FastifyInstance, sso: StaffSsoService): void {
  app.post('/staff/auth/sso/start', async (req) => {
    const device = deviceOf(req);
    return sso.start(device ? { device } : {});
  });

  app.post('/staff/auth/sso/callback', async (req, reply) => {
    const r = z.object({ code: z.string().min(1).max(2048), state: z.string().min(16).max(128) }).strict().safeParse(req.body);
    if (!r.success) return reply.code(400).send({ error: 'invalid_request' });
    const device = deviceOf(req);
    const s = await sso.finish({ ...r.data, ip: req.ip, ...(device ? { device } : {}) });
    return { token: s.token, expiresAt: s.expiresAt.toISOString() };
  });
}
