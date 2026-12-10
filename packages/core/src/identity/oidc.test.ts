// Staff OIDC: flag-gated, MFA required, pre-existing staff only, single-use state, verified tokens.
import { generateKeyPairSync, sign, type KeyObject } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { createHarness, type Harness } from '../test-support';
import { ephemeralSecrets } from '../secrets';
import { AuthenticationError } from '../errors';
import { StaffSsoService, oidcConfigFromEnv, type OidcConfig } from './oidc';

let h: Harness | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

const ISS = 'https://idp.example.test';
const cfg: OidcConfig = { issuer: ISS, clientId: 'chema-portal', clientSecret: 'shh', redirectUri: 'https://portal.example.test/sso/callback' };

function fakeIdp(claims: (nonce: string) => Record<string, unknown>, opts: { alg?: string; key?: KeyObject } = {}) {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'k1', alg: 'RS256', use: 'sig' };
  let lastNonce = '';
  let lastVerifier = '';
  const jwt = (payload: Record<string, unknown>) => {
    const head = Buffer.from(JSON.stringify({ alg: opts.alg ?? 'RS256', kid: 'k1', typ: 'JWT' })).toString('base64url');
    const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
    const sig = sign('RSA-SHA256', Buffer.from(`${head}.${body}`), opts.key ?? privateKey).toString('base64url');
    return `${head}.${body}.${sig}`;
  };
  const f = async (url: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const u = String(url);
    if (u.endsWith('/.well-known/openid-configuration')) {
      return Response.json({ issuer: ISS, authorization_endpoint: `${ISS}/authorize`, token_endpoint: `${ISS}/token`, jwks_uri: `${ISS}/jwks` });
    }
    if (u === `${ISS}/jwks`) return Response.json({ keys: [jwk] });
    if (u === `${ISS}/token`) {
      const form = new URLSearchParams(String(init?.body));
      lastVerifier = form.get('code_verifier') ?? '';
      if (form.get('code') !== 'good-code') return new Response('{}', { status: 400 });
      return Response.json({ id_token: jwt(claims(lastNonce)) });
    }
    throw new Error(`unexpected fetch ${u}`);
  };
  return {
    fetch: f as typeof fetch,
    /** Simulates the browser leg: remembers the nonce and PKCE challenge the IdP was given. */
    authorize(url: string) {
      const q = new URL(url).searchParams;
      lastNonce = q.get('nonce') ?? '';
      return { state: q.get('state') ?? '', challenge: q.get('code_challenge') ?? '', verifier: () => lastVerifier };
    },
  };
}

async function setup(claims: (nonce: string, login: string) => Record<string, unknown>, enabled = true, idpOpts = {}) {
  h = await createHarness();
  const staff = await h.staff('OPS_FINANCE');
  const now = Math.trunc(h.now().getTime() / 1000);
  const idp = fakeIdp((nonce) => ({ iss: ISS, aud: 'chema-portal', exp: now + 300, iat: now, nonce, amr: ['pwd', 'mfa'], ...claims(nonce, staff.login) }), idpOpts);
  const sso = new StaffSsoService({ db: h.db, audit: h.audit, secrets: ephemeralSecrets(), config: cfg, enabled: async () => enabled, clock: h.now, fetch: idp.fetch });
  return { sso, idp, staff };
}

const reasonOf = async (p: Promise<unknown>) => {
  try {
    await p;
    return 'OK';
  } catch (err) {
    return err instanceof AuthenticationError ? err.reason : String(err);
  }
};

describe('staff OIDC sign-in', () => {
  it('signs in an existing staff member with MFA; PKCE + state are single-use', async () => {
    const { sso, idp, staff } = await setup((_n, login) => ({ email: login }));
    const { url } = await sso.start({ device: 'dev-1' });
    expect(url).toContain(`${ISS}/authorize?`);
    expect(url).toContain('code_challenge_method=S256');
    const leg = idp.authorize(url);
    const session = await sso.finish({ code: 'good-code', state: leg.state, device: 'dev-1' });
    expect(await h!.auth.authenticate(session.token, { device: 'other' })).toBeNull(); // bound to the device
    const actor = await h!.auth.authenticate(session.token, { device: 'dev-1' });
    expect(actor).toMatchObject({ kind: 'STAFF', staffRole: 'OPS_FINANCE', personId: staff.personId });
    // The verifier sent matches the challenge given to the IdP.
    const { createHash } = await import('node:crypto');
    expect(createHash('sha256').update(leg.verifier()).digest('base64url')).toBe(leg.challenge);
    expect(await reasonOf(sso.finish({ code: 'good-code', state: leg.state, device: 'dev-1' }))).toBe('SSO_STATE_INVALID');
  }, 30_000);

  it('refuses without MFA, for unknown staff, on another device, or when the flag is off', async () => {
    let s = await setup((_n, login) => ({ email: login, amr: ['pwd'] }));
    expect(await reasonOf(s.sso.finish({ code: 'good-code', state: s.idp.authorize((await s.sso.start({})).url).state }))).toBe('SSO_MFA_NOT_ASSERTED');
    const { rows } = await h!.db.query<{ reason_code: string }>("SELECT reason_code FROM audit_log WHERE action = 'identity.staff_login' AND authz_result = 'DENIED'");
    expect(rows.map((r) => r.reason_code)).toEqual(['SSO_MFA_NOT_ASSERTED']);
    await h!.close();
    s = await setup(() => ({ email: 'stranger@example.test' }));
    expect(await reasonOf(s.sso.finish({ code: 'good-code', state: s.idp.authorize((await s.sso.start({})).url).state }))).toBe('SSO_NO_STAFF_ACCOUNT');
    expect(await reasonOf(s.sso.finish({ code: 'good-code', state: s.idp.authorize((await s.sso.start({ device: 'a' })).url).state, device: 'b' }))).toBe('SSO_DEVICE_MISMATCH');
    await h!.close();
    s = await setup((_n, login) => ({ email: login }), false);
    expect(await reasonOf(s.sso.start({}))).toBe('SSO_DISABLED');
  }, 30_000);

  it('refuses a bad nonce, wrong audience, expired token or a forged signature', async () => {
    type Claims = (n: string, l: string) => Record<string, unknown>;
    const cases: [Claims, string, object?][] = [
      [(_n, l) => ({ email: l, nonce: 'other' }), 'SSO_BAD_NONCE'],
      [(_n, l) => ({ email: l, aud: 'someone-else' }), 'SSO_BAD_AUDIENCE'],
      [(_n, l) => ({ email: l, exp: 1 }), 'SSO_EXPIRED'],
    ];
    cases.push([(_n, l) => ({ email: l }), 'SSO_BAD_SIGNATURE', { key: generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey }]);
    cases.push([(_n, l) => ({ email: l }), 'SSO_BAD_SIGNATURE', { alg: 'HS256' }]);
    for (const [claims, want, idpOpts] of cases) {
      const s = await setup(claims, true, idpOpts ?? {});
      expect(await reasonOf(s.sso.finish({ code: 'good-code', state: s.idp.authorize((await s.sso.start({})).url).state }))).toBe(want);
      await h!.close();
      h = undefined;
    }
  }, 30_000);

  it('env config is all-or-nothing', () => {
    expect(oidcConfigFromEnv({})).toBeNull();
    expect(() => oidcConfigFromEnv({ CHEMA_OIDC_ISSUER: ISS })).toThrow(/needs/);
  });
});
