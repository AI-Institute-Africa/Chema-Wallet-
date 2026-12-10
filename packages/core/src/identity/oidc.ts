// Staff single sign-on: OpenID Connect authorization code + PKCE (D14, flag
// `staff.sso_enabled`, default off). The IdP authenticates; Chema authorises.
//  - Only pre-existing, enabled staff accounts can sign in (no auto-provisioning;
//    roles are never taken from the IdP).
//  - The IdP must assert MFA (amr / acr), or the sign-in is refused: no staff
//    session exists without MFA, as with password + TOTP.
//  - The id_token is verified here (JWKS signature, iss, aud, exp, nonce).
//  - PKCE verifier and nonce are HMAC(state): nothing secret is stored, and a
//    state is single-use and expires.
import { createHash, createHmac, createPublicKey, verify as verifySig } from 'node:crypto';
import type { SqlClient } from '@chema/shared';
import type { AuditSink } from '../audit/sink';
import type { StaffRole } from '../authz/types';
import { randomToken, sha256Hex } from '../crypto';
import { AuthenticationError } from '../errors';
import type { Secrets } from '../secrets';
import { createSession, type Clock, type IssuedSession } from './sessions';

export interface OidcConfig {
  issuer: string;
  clientId: string;
  clientSecret: string;
  /** The portal's callback page, registered with the IdP. */
  redirectUri: string;
  /** id_token claim matched to staff_account.login (default "email"). */
  loginClaim?: string;
  /** Any of these in `amr` counts as MFA (default: mfa, otp, hwk, swk). */
  mfaAmr?: readonly string[];
  /** Alternatively an exact `acr` value the IdP uses for MFA. */
  mfaAcr?: string;
}

/** A public JWK as published by the IdP (RSA or EC). */
type JsonWebKey = { kty: string; kid?: string; [k: string]: unknown };

interface Discovery {
  issuer: string;
  authorization_endpoint: string;
  token_endpoint: string;
  jwks_uri: string;
}

const b64url = (b: Buffer) => b.toString('base64url');
const STATE_TTL_MS = 10 * 60_000;
const CLOCK_SKEW_S = 120;

export function oidcConfigFromEnv(env: Record<string, string | undefined>): OidcConfig | null {
  const issuer = env['CHEMA_OIDC_ISSUER']?.trim();
  if (!issuer) return null;
  const clientId = env['CHEMA_OIDC_CLIENT_ID']?.trim();
  const clientSecret = env['CHEMA_OIDC_CLIENT_SECRET']?.trim();
  const redirectUri = env['CHEMA_OIDC_REDIRECT_URI']?.trim();
  if (!clientId || !clientSecret || !redirectUri) throw new Error('CHEMA_OIDC_ISSUER needs CHEMA_OIDC_CLIENT_ID, _CLIENT_SECRET and _REDIRECT_URI');
  const amr = env['CHEMA_OIDC_MFA_AMR']?.split(',').map((s) => s.trim()).filter(Boolean);
  return {
    issuer,
    clientId,
    clientSecret,
    redirectUri,
    ...(env['CHEMA_OIDC_LOGIN_CLAIM'] ? { loginClaim: env['CHEMA_OIDC_LOGIN_CLAIM'] } : {}),
    ...(amr?.length ? { mfaAmr: amr } : {}),
    ...(env['CHEMA_OIDC_MFA_ACR'] ? { mfaAcr: env['CHEMA_OIDC_MFA_ACR'] } : {}),
  };
}

export class StaffSsoService {
  private discovery: Discovery | null = null;
  private jwks: { at: number; keys: (JsonWebKey & { kid?: string })[] } | null = null;
  private readonly clock: Clock;
  private readonly fetch: typeof fetch;
  private readonly key: Buffer;

  constructor(
    private readonly deps: {
      db: SqlClient;
      audit: AuditSink;
      secrets: Secrets;
      config: OidcConfig;
      /** Reads `staff.sso_enabled` at call time. */
      enabled: () => Promise<boolean>;
      clock?: Clock;
      fetch?: typeof fetch;
    },
  ) {
    this.clock = deps.clock ?? (() => new Date());
    this.fetch = deps.fetch ?? fetch;
    this.key = createHmac('sha256', deps.secrets.authKey).update('chema:staff-oidc:v1').digest();
  }

  private derive(label: string, state: string): string {
    return b64url(createHmac('sha256', this.key).update(`${label}:${state}`).digest());
  }

  private async discover(): Promise<Discovery> {
    if (this.discovery) return this.discovery;
    const base = this.deps.config.issuer.replace(/\/+$/, '');
    const res = await this.fetch(`${base}/.well-known/openid-configuration`);
    if (!res.ok) throw new Error(`OIDC discovery failed: HTTP ${res.status}`);
    const d = (await res.json()) as Discovery;
    if (d.issuer !== this.deps.config.issuer) throw new Error('OIDC discovery issuer mismatch');
    this.discovery = d;
    return d;
  }

  private async keyFor(kid: string | undefined): Promise<JsonWebKey> {
    const load = async () => {
      const res = await this.fetch((await this.discover()).jwks_uri);
      if (!res.ok) throw new Error(`OIDC JWKS fetch failed: HTTP ${res.status}`);
      this.jwks = { at: Date.now(), keys: ((await res.json()) as { keys: (JsonWebKey & { kid?: string })[] }).keys };
    };
    if (!this.jwks || Date.now() - this.jwks.at > 3_600_000) await load();
    let k = this.jwks?.keys.find((x) => x.kid === kid);
    if (!k) {
      await load(); // key rotation
      k = this.jwks?.keys.find((x) => x.kid === kid);
    }
    if (!k) throw new AuthenticationError('SSO_UNKNOWN_KEY');
    return k;
  }

  /** Begin a sign-in: returns the IdP URL to send the browser to. */
  async start(input: { device?: string }): Promise<{ url: string }> {
    if (!(await this.deps.enabled())) throw new AuthenticationError('SSO_DISABLED');
    const d = await this.discover();
    const state = randomToken(24);
    const now = this.clock();
    await this.deps.db.query(
      'INSERT INTO staff_sso_attempt (state_hash, device_ref, created_at, expires_at) VALUES ($1, $2, $3, $4)',
      [sha256Hex(state), input.device ?? null, now.toISOString(), new Date(now.getTime() + STATE_TTL_MS).toISOString()],
    );
    const challenge = b64url(createHash('sha256').update(this.derive('pkce', state)).digest());
    const params = new URLSearchParams({
      response_type: 'code',
      client_id: this.deps.config.clientId,
      redirect_uri: this.deps.config.redirectUri,
      scope: 'openid email profile',
      state,
      nonce: this.derive('nonce', state),
      code_challenge: challenge,
      code_challenge_method: 'S256',
    });
    return { url: `${d.authorization_endpoint}?${params.toString()}` };
  }

  /** Finish a sign-in from the portal callback: verified MFA + known staff ⇒ staff session. */
  async finish(input: { code: string; state: string; ip?: string; device?: string }): Promise<IssuedSession> {
    const deny = async (reason: string, login?: string): Promise<never> => {
      await this.deps.audit.record({
        action: 'identity.staff_login', actorId: 'anonymous', actorRole: 'ANONYMOUS', channel: 'ADMIN',
        subjectType: 'staff_account', subjectId: login ?? 'unknown', authzResult: 'DENIED', reasonCode: reason,
        ts: this.clock(), ...(input.ip ? { ip: input.ip } : {}),
      });
      throw new AuthenticationError(reason);
    };
    if (!(await this.deps.enabled())) return deny('SSO_DISABLED');
    const now = this.clock();

    // Single use: mark the state used first; an expired, unknown or used state stops here.
    const { rows: used } = await this.deps.db.query<{ device_ref: string | null }>(
      'UPDATE staff_sso_attempt SET used_at = $2 WHERE state_hash = $1 AND used_at IS NULL AND expires_at > $2 RETURNING device_ref',
      [sha256Hex(input.state), now.toISOString()],
    );
    if (!used[0]) return deny('SSO_STATE_INVALID');
    if (used[0].device_ref && used[0].device_ref !== (input.device ?? null)) return deny('SSO_DEVICE_MISMATCH');

    const d = await this.discover();
    const res = await this.fetch(d.token_endpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', authorization: `Basic ${Buffer.from(`${encodeURIComponent(this.deps.config.clientId)}:${encodeURIComponent(this.deps.config.clientSecret)}`).toString('base64')}` },
      body: new URLSearchParams({ grant_type: 'authorization_code', code: input.code, redirect_uri: this.deps.config.redirectUri, code_verifier: this.derive('pkce', input.state) }).toString(),
    });
    if (!res.ok) return deny('SSO_TOKEN_EXCHANGE_FAILED');
    const idToken = ((await res.json()) as { id_token?: string }).id_token;
    if (!idToken) return deny('SSO_NO_ID_TOKEN');

    let claims: Record<string, unknown>;
    try {
      claims = await this.verifyIdToken(idToken, this.derive('nonce', input.state), now);
    } catch (err) {
      return deny(err instanceof AuthenticationError ? err.reason : 'SSO_ID_TOKEN_INVALID');
    }
    const amr = Array.isArray(claims['amr']) ? (claims['amr'] as unknown[]).map(String) : [];
    const mfaAmr = this.deps.config.mfaAmr ?? ['mfa', 'otp', 'hwk', 'swk'];
    const mfa = amr.some((a) => mfaAmr.includes(a)) || (this.deps.config.mfaAcr !== undefined && claims['acr'] === this.deps.config.mfaAcr);
    const login = String(claims[this.deps.config.loginClaim ?? 'email'] ?? '').trim().toLowerCase();
    if (!login) return deny('SSO_NO_LOGIN_CLAIM');
    if (!mfa) return deny('SSO_MFA_NOT_ASSERTED', login);

    const out = await this.deps.db.transaction(async (tx) => {
      const { rows } = await tx.query<{ id: string; person_id: string; staff_role: StaffRole; disabled_at: Date | null }>(
        'SELECT id, person_id, staff_role, disabled_at FROM staff_account WHERE lower(login) = $1 FOR UPDATE',
        [login],
      );
      const row = rows[0];
      if (!row) return { ok: false as const, reason: 'SSO_NO_STAFF_ACCOUNT' };
      if (row.disabled_at) return { ok: false as const, reason: 'DISABLED' };
      const session = await createSession(
        tx,
        { personId: row.person_id, kind: 'STAFF', channel: 'ADMIN', staffId: row.id, ...(input.ip ? { ip: input.ip } : {}), ...(input.device ? { device: input.device } : {}) },
        now,
      );
      await this.deps.audit.record(
        {
          action: 'identity.staff_login', actorId: row.person_id, actorRole: row.staff_role, channel: 'ADMIN', sessionRef: session.sessionId,
          subjectType: 'staff_account', subjectId: row.id, authzResult: 'ALLOWED', reasonCode: 'SSO_MFA_OK', ts: now,
          ...(input.ip ? { ip: input.ip } : {}), ...(input.device ? { device: input.device } : {}),
        },
        tx,
      );
      return { ok: true as const, session };
    });
    if (!out.ok) return deny(out.reason, login);
    return out.session;
  }

  private async verifyIdToken(jwt: string, nonce: string, now: Date): Promise<Record<string, unknown>> {
    const parts = jwt.split('.');
    if (parts.length !== 3) throw new AuthenticationError('SSO_ID_TOKEN_INVALID');
    const [h, p, s] = parts as [string, string, string];
    const header = JSON.parse(Buffer.from(h, 'base64url').toString('utf8')) as { alg?: string; kid?: string };
    const claims = JSON.parse(Buffer.from(p, 'base64url').toString('utf8')) as Record<string, unknown>;
    const jwk = await this.keyFor(header.kid);
    const key = createPublicKey({ key: jwk, format: 'jwk' });
    const data = Buffer.from(`${h}.${p}`);
    const sig = Buffer.from(s, 'base64url');
    const ok =
      header.alg === 'RS256' ? verifySig('RSA-SHA256', data, key, sig)
      : header.alg === 'ES256' ? verifySig('SHA256', data, { key, dsaEncoding: 'ieee-p1363' }, sig)
      : false; // "none", HS*, anything else: refused
    if (!ok) throw new AuthenticationError('SSO_BAD_SIGNATURE');
    const t = Math.trunc(now.getTime() / 1000); // epoch seconds (a time, not money)
    const aud = claims['aud'];
    if (claims['iss'] !== this.deps.config.issuer) throw new AuthenticationError('SSO_BAD_ISSUER');
    if (!(aud === this.deps.config.clientId || (Array.isArray(aud) && aud.includes(this.deps.config.clientId)))) throw new AuthenticationError('SSO_BAD_AUDIENCE');
    if (typeof claims['exp'] !== 'number' || claims['exp'] + CLOCK_SKEW_S < t) throw new AuthenticationError('SSO_EXPIRED');
    if (typeof claims['iat'] === 'number' && claims['iat'] - CLOCK_SKEW_S > t) throw new AuthenticationError('SSO_NOT_YET_VALID');
    if (claims['nonce'] !== nonce) throw new AuthenticationError('SSO_BAD_NONCE');
    return claims;
  }
}
