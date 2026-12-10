import { mkdtemp, readFile, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCoreServices, DemoFixedOtpProvider, DevFileOtpProvider, ephemeralSecrets, MemoryBlobStore, MockMalwareScanner, MockOtpProvider } from '@chema/core';
import { migratedTestDb } from '@chema/shared/testing';
import { describe, expect, it } from 'vitest';
import { chooseOtpProvider } from './otp';

describe('OTP provider choice', () => {
  it('defaults to the mock (codes go nowhere)', () => {
    expect(chooseOtpProvider({}).provider).toBeInstanceOf(MockOtpProvider);
  });

  it('refuses the dev file provider in production', () => {
    const c = chooseOtpProvider({ CHEMA_DEV_OTP_FILE: '/tmp/x', NODE_ENV: 'production' });
    expect(c.provider).toBeInstanceOf(MockOtpProvider);
    expect(c.warning).toMatch(/ignored/);
  });

  it('demo fixed code: chosen outside production, refused in production or when malformed', () => {
    const demo = chooseOtpProvider({ CHEMA_DEMO_OTP_CODE: '123456', NODE_ENV: 'development' });
    expect(demo.provider).toBeInstanceOf(DemoFixedOtpProvider);
    expect(demo.warning).toMatch(/DEMO ONLY/);
    const prod = chooseOtpProvider({ CHEMA_DEMO_OTP_CODE: '123456', NODE_ENV: 'production' });
    expect(prod.provider).toBeInstanceOf(MockOtpProvider);
    expect(prod.warning).toMatch(/not allowed with NODE_ENV=production/);
    expect(chooseOtpProvider({ CHEMA_DEMO_OTP_CODE: '12ab' }).provider).toBeInstanceOf(MockOtpProvider);
  });

  it('demo fixed code in production only on a declared demo site', () => {
    const site = chooseOtpProvider({ CHEMA_DEMO_OTP_CODE: '123456', NODE_ENV: 'production', CHEMA_DEPLOYMENT: 'demo' });
    expect(site.provider).toBeInstanceOf(DemoFixedOtpProvider);
    expect(site.warning).toMatch(/DEMO SITE/);
    // Anything other than exactly "demo" keeps the production refusal.
    for (const kind of ['Demo', 'staging', '']) {
      const c = chooseOtpProvider({ CHEMA_DEMO_OTP_CODE: '123456', NODE_ENV: 'production', CHEMA_DEPLOYMENT: kind });
      expect(c.provider).toBeInstanceOf(MockOtpProvider);
    }
    // The site switch alone never invents a code.
    expect(chooseOtpProvider({ NODE_ENV: 'production', CHEMA_DEPLOYMENT: 'demo' }).provider).toBeInstanceOf(MockOtpProvider);
  });

  it('demo fixed code signs a customer in with 123456; a wrong code still fails', async () => {
    const db = await migratedTestDb();
    try {
      const core = createCoreServices({ db, secrets: ephemeralSecrets(), otp: new DemoFixedOtpProvider('123456'), blobs: new MemoryBlobStore(), scanner: new MockMalwareScanner() });
      const a = await core.auth.startLogin({ phone: '+263771000009', channel: 'WEB' });
      expect(a.demoCode).toBe('123456'); // shown by the demo UI
      await expect(core.auth.verifyLogin({ challengeId: a.challengeId, code: '000000' })).rejects.toThrow();
      const b = await core.auth.startLogin({ phone: '+263771000010', channel: 'WEB' });
      const s = await core.auth.verifyLogin({ challengeId: b.challengeId, code: '123456' });
      expect(s.token).toEqual(expect.any(String));
    } finally {
      await db.close();
    }
  });

  it('never returns a demo code with a real (non-demo) provider', async () => {
    const db = await migratedTestDb();
    try {
      const core = createCoreServices({ db, secrets: ephemeralSecrets(), otp: new MockOtpProvider(), blobs: new MemoryBlobStore(), scanner: new MockMalwareScanner() });
      const a = await core.auth.startLogin({ phone: '+263771000011', channel: 'WEB' });
      expect(Object.keys(a)).toEqual(['challengeId']);
    } finally {
      await db.close();
    }
  });

  it('dev file provider appends one JSON line per code to the file', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'chema-otp-'));
    const path = join(dir, 'otp.log');
    const c = chooseOtpProvider({ CHEMA_DEV_OTP_FILE: path, NODE_ENV: 'development' });
    expect(c.provider).toBeInstanceOf(DevFileOtpProvider);
    await c.provider.send({ phoneE164: '+263771000001', via: 'SMS' }, '123456');
    await c.provider.send({ phoneE164: '+263771000002', via: 'WHATSAPP' }, '654321');
    const lines = (await readFile(path, 'utf8')).trim().split('\n').map((l) => JSON.parse(l) as { phone: string; code: string });
    expect(lines.map((l) => [l.phone, l.code])).toEqual([
      ['+263771000001', '123456'],
      ['+263771000002', '654321'],
    ]);
    if (process.platform !== 'win32') expect((await stat(path)).mode & 0o777).toBe(0o600);
  });
});
