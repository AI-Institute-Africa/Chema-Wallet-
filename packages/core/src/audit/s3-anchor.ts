// WORM anchor sink: one object per anchor in an S3 bucket with Object Lock
// (or any S3-compatible store that implements it). Objects are written once,
// under a retention the database operators cannot shorten (COMPLIANCE mode),
// ideally in a separate account. The key carries the whole anchor, so reading
// the anchors back is a listing, not one GET per anchor.
//
// Plain fetch + AWS Signature V4: no SDK dependency on the audit path.
import { createHash, createHmac } from 'node:crypto';
import type { AnchorSink, AuditAnchor } from './anchor';

export interface S3Credentials {
  accessKeyId: string;
  secretAccessKey: string;
  sessionToken?: string;
}

export interface S3AnchorOptions {
  bucket: string;
  region: string;
  credentials: S3Credentials;
  /** Key prefix, e.g. "audit-anchors/prod/". */
  prefix?: string;
  /** S3-compatible endpoint (path-style), e.g. https://minio.internal:9000. Unset ⇒ AWS virtual-hosted. */
  endpoint?: string;
  /** Per-object COMPLIANCE retention. Unset ⇒ the bucket's default retention applies. */
  retainDays?: number;
  fetch?: typeof fetch;
  clock?: () => Date;
}

const sha256 = (data: string | Buffer) => createHash('sha256').update(data).digest('hex');
const hmac = (key: Buffer | string, data: string) => createHmac('sha256', key).update(data).digest();

/** RFC 3986 encoding as SigV4 wants it (S3 keys keep '/'). */
function uriEncode(s: string, keepSlash: boolean): string {
  return Array.from(Buffer.from(s, 'utf8'))
    .map((b) => {
      const c = String.fromCharCode(b);
      if (/[A-Za-z0-9\-._~]/.test(c) || (keepSlash && c === '/')) return c;
      return `%${b.toString(16).toUpperCase().padStart(2, '0')}`;
    })
    .join('');
}

export interface SignInput {
  method: string;
  host: string;
  /** Path, already starting with '/', not yet encoded. */
  path: string;
  query?: Record<string, string>;
  headers: Record<string, string>;
  payloadHash: string;
  region: string;
  service?: string;
  credentials: S3Credentials;
  amzDate: string; // YYYYMMDDTHHMMSSZ
}

/** AWS Signature Version 4: returns the Authorization header value. */
export function signV4(i: SignInput): string {
  const service = i.service ?? 's3';
  const date = i.amzDate.slice(0, 8);
  const headers: Record<string, string> = { host: i.host };
  for (const [k, v] of Object.entries(i.headers)) headers[k.toLowerCase()] = v.trim().replace(/\s+/g, ' ');
  const names = Object.keys(headers).sort();
  const canonicalHeaders = names.map((n) => `${n}:${headers[n]}\n`).join('');
  const signedHeaders = names.join(';');
  const query = Object.entries(i.query ?? {})
    .map(([k, v]) => [uriEncode(k, false), uriEncode(v, false)] as const)
    .sort(([a, x], [b, y]) => (a < b ? -1 : a > b ? 1 : x < y ? -1 : x > y ? 1 : 0))
    .map(([k, v]) => `${k}=${v}`)
    .join('&');
  const canonicalRequest = [i.method, uriEncode(i.path, true), query, canonicalHeaders, signedHeaders, i.payloadHash].join('\n');
  const scope = `${date}/${i.region}/${service}/aws4_request`;
  const stringToSign = ['AWS4-HMAC-SHA256', i.amzDate, scope, sha256(canonicalRequest)].join('\n');
  const kDate = hmac(`AWS4${i.credentials.secretAccessKey}`, date);
  const kSigning = hmac(hmac(hmac(kDate, i.region), service), 'aws4_request');
  const signature = createHmac('sha256', kSigning).update(stringToSign).digest('hex');
  return `AWS4-HMAC-SHA256 Credential=${i.credentials.accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;
}

const amzDateOf = (d: Date) => d.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');

/** Key = <prefix><seq, 20 digits>_<hash>_<anchoredAt ms>.json: sorts by seq and holds the whole anchor. */
export function anchorKey(prefix: string, a: AuditAnchor): string {
  return `${prefix}${a.seq.padStart(20, '0')}_${a.hash}_${Date.parse(a.anchoredAt)}.json`;
}

const KEY_RE = /(\d{20})_([0-9a-f]{64})_(\d{1,15})\.json$/;

export function anchorFromKey(key: string): AuditAnchor | null {
  const m = KEY_RE.exec(key);
  if (!m) return null;
  const seq = (m[1] as string).replace(/^0+/, '');
  if (!seq) return null;
  return { seq, hash: m[2] as string, anchoredAt: new Date(Number(m[3])).toISOString() };
}

export class S3ObjectLockAnchorSink implements AnchorSink {
  private readonly fetch: typeof fetch;
  private readonly clock: () => Date;
  private readonly prefix: string;

  constructor(private readonly o: S3AnchorOptions) {
    this.fetch = o.fetch ?? fetch;
    this.clock = o.clock ?? (() => new Date());
    this.prefix = o.prefix ?? 'audit-anchors/';
  }

  private target(key: string): { url: string; host: string; path: string } {
    if (this.o.endpoint) {
      const base = new URL(this.o.endpoint);
      const path = `/${this.o.bucket}${key ? `/${key}` : '/'}`;
      return { url: `${base.origin}${uriEncode(path, true)}`, host: base.host, path };
    }
    const host = `${this.o.bucket}.s3.${this.o.region}.amazonaws.com`;
    const path = `/${key}`;
    return { url: `https://${host}${uriEncode(path, true)}`, host, path };
  }

  private async request(method: string, key: string, opts: { body?: Buffer; headers?: Record<string, string>; query?: Record<string, string> } = {}): Promise<Response> {
    const t = this.target(key);
    const payloadHash = sha256(opts.body ?? '');
    const amzDate = amzDateOf(this.clock());
    const headers: Record<string, string> = {
      ...(opts.headers ?? {}),
      'x-amz-content-sha256': payloadHash,
      'x-amz-date': amzDate,
      ...(this.o.credentials.sessionToken ? { 'x-amz-security-token': this.o.credentials.sessionToken } : {}),
    };
    const authorization = signV4({ method, host: t.host, path: t.path, ...(opts.query ? { query: opts.query } : {}), headers, payloadHash, region: this.o.region, credentials: this.o.credentials, amzDate });
    const qs = opts.query ? `?${Object.entries(opts.query).map(([k, v]) => `${uriEncode(k, false)}=${uriEncode(v, false)}`).join('&')}` : '';
    return this.fetch(`${t.url}${qs}`, { method, headers: { ...headers, authorization }, ...(opts.body ? { body: new Uint8Array(opts.body) } : {}) });
  }

  async append(anchor: AuditAnchor): Promise<void> {
    const body = Buffer.from(`${JSON.stringify(anchor)}\n`, 'utf8');
    const headers: Record<string, string> = {
      'content-type': 'application/json',
      // Object Lock uploads must carry an integrity header.
      'content-md5': createHash('md5').update(body).digest('base64'),
      // Never overwrite: a second write of the same key fails instead of replacing it.
      'if-none-match': '*',
    };
    if (this.o.retainDays && this.o.retainDays > 0) {
      headers['x-amz-object-lock-mode'] = 'COMPLIANCE';
      headers['x-amz-object-lock-retain-until-date'] = new Date(this.clock().getTime() + this.o.retainDays * 86_400_000).toISOString();
    }
    const res = await this.request('PUT', anchorKey(this.prefix, anchor), { body, headers });
    if (!res.ok) throw new Error(`anchor PUT failed: HTTP ${res.status} ${(await res.text()).slice(0, 200)}`);
  }

  async readAll(): Promise<AuditAnchor[]> {
    const out: AuditAnchor[] = [];
    let token: string | undefined;
    do {
      const query: Record<string, string> = { 'list-type': '2', prefix: this.prefix, ...(token ? { 'continuation-token': token } : {}) };
      const res = await this.request('GET', '', { query });
      const xml = await res.text();
      if (!res.ok) throw new Error(`anchor list failed: HTTP ${res.status} ${xml.slice(0, 200)}`);
      for (const m of xml.matchAll(/<Key>([^<]+)<\/Key>/g)) {
        const key = (m[1] as string).replace(/&amp;/g, '&');
        const a = anchorFromKey(key);
        // An object under the prefix that is not an anchor is evidence of interference: refuse, never skip.
        if (!a) throw new Error(`unexpected object in anchor prefix: ${key}`);
        out.push(a);
      }
      const truncated = /<IsTruncated>true<\/IsTruncated>/.test(xml);
      token = truncated ? /<NextContinuationToken>([^<]+)<\/NextContinuationToken>/.exec(xml)?.[1] : undefined;
    } while (token);
    return out.sort((a, b) => (BigInt(a.seq) < BigInt(b.seq) ? -1 : BigInt(a.seq) > BigInt(b.seq) ? 1 : 0));
  }
}

/** CHEMA_AUDIT_S3_* ⇒ the WORM sink; otherwise null (callers fall back to the file sink). */
export function s3AnchorSinkFromEnv(env: Record<string, string | undefined>): S3ObjectLockAnchorSink | null {
  const bucket = env['CHEMA_AUDIT_S3_BUCKET']?.trim();
  if (!bucket) return null;
  const region = env['CHEMA_AUDIT_S3_REGION']?.trim();
  const accessKeyId = env['CHEMA_AUDIT_S3_ACCESS_KEY_ID']?.trim();
  const secretAccessKey = env['CHEMA_AUDIT_S3_SECRET_ACCESS_KEY']?.trim();
  if (!region || !accessKeyId || !secretAccessKey) throw new Error('CHEMA_AUDIT_S3_BUCKET needs CHEMA_AUDIT_S3_REGION, _ACCESS_KEY_ID and _SECRET_ACCESS_KEY');
  const retain = Number.parseInt(env['CHEMA_AUDIT_S3_RETAIN_DAYS'] ?? '', 10);
  const sessionToken = env['CHEMA_AUDIT_S3_SESSION_TOKEN']?.trim();
  return new S3ObjectLockAnchorSink({
    bucket,
    region,
    credentials: { accessKeyId, secretAccessKey, ...(sessionToken ? { sessionToken } : {}) },
    ...(env['CHEMA_AUDIT_S3_PREFIX'] ? { prefix: env['CHEMA_AUDIT_S3_PREFIX'] } : {}),
    ...(env['CHEMA_AUDIT_S3_ENDPOINT'] ? { endpoint: env['CHEMA_AUDIT_S3_ENDPOINT'] } : {}),
    ...(retain > 0 ? { retainDays: retain } : {}),
  });
}
