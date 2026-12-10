// WORM anchor sink: SigV4 matches AWS's published example; objects are write-once.
import { describe, expect, it } from 'vitest';
import { anchorFromKey, anchorKey, S3ObjectLockAnchorSink, s3AnchorSinkFromEnv, signV4 } from './s3-anchor';

describe('signV4', () => {
  it('matches the AWS S3 documentation example (GET Object)', () => {
    const auth = signV4({
      method: 'GET',
      host: 'examplebucket.s3.amazonaws.com',
      path: '/test.txt',
      headers: {
        range: 'bytes=0-9',
        'x-amz-content-sha256': 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
        'x-amz-date': '20130524T000000Z',
      },
      payloadHash: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
      region: 'us-east-1',
      // AWS's published documentation example credentials (not a real key).
      credentials: { accessKeyId: 'AKIAIOSFODNN7EXAMPLE', secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY' }, // secret-scan:allow
      amzDate: '20130524T000000Z',
    });
    expect(auth).toBe(
      'AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request, SignedHeaders=host;range;x-amz-content-sha256;x-amz-date, Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41', // secret-scan:allow (AWS doc example)
    );
  });
});

/** In-memory bucket: honours If-None-Match: * and paginates listings. */
function fakeBucket() {
  const objects = new Map<string, { body: string; headers: Record<string, string> }>();
  const f = async (url: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const u = new URL(String(url));
    const headers = Object.fromEntries(Object.entries((init?.headers ?? {}) as Record<string, string>).map(([k, v]) => [k.toLowerCase(), v]));
    expect(headers['authorization']).toMatch(/^AWS4-HMAC-SHA256 Credential=AK\//);
    const key = decodeURIComponent(u.pathname.replace(/^\/anchors-bucket\/?/, ''));
    if (init?.method === 'PUT') {
      if (objects.has(key) && headers['if-none-match'] === '*') return new Response('PreconditionFailed', { status: 412 });
      objects.set(key, { body: Buffer.from(init.body as Uint8Array).toString('utf8'), headers });
      return new Response('', { status: 200 });
    }
    const prefix = u.searchParams.get('prefix') ?? '';
    const all = [...objects.keys()].filter((k) => k.startsWith(prefix)).sort();
    const start = Number(u.searchParams.get('continuation-token') ?? '0');
    const page = all.slice(start, start + 2);
    const more = start + 2 < all.length;
    const xml = `<ListBucketResult>${page.map((k) => `<Contents><Key>${k}</Key></Contents>`).join('')}<IsTruncated>${more}</IsTruncated>${more ? `<NextContinuationToken>${start + 2}</NextContinuationToken>` : ''}</ListBucketResult>`;
    return new Response(xml, { status: 200 });
  };
  return { objects, fetch: f as typeof fetch };
}

const H = (c: string) => c.repeat(64);

describe('S3ObjectLockAnchorSink', () => {
  it('writes once with COMPLIANCE retention and reads anchors back from keys, in seq order', async () => {
    const b = fakeBucket();
    const now = new Date('2026-12-10T08:00:00Z');
    const sink = new S3ObjectLockAnchorSink({
      bucket: 'anchors-bucket', region: 'af-south-1', endpoint: 'https://s3.example.test',
      credentials: { accessKeyId: 'AK', secretAccessKey: 'SK' }, prefix: 'prod/', retainDays: 2555, fetch: b.fetch, clock: () => now,
    });
    const a1 = { seq: '9', hash: H('a'), anchoredAt: '2026-12-10T07:00:00.000Z' };
    const a2 = { seq: '10', hash: H('b'), anchoredAt: '2026-12-10T07:05:00.000Z' };
    const a3 = { seq: '120', hash: H('c'), anchoredAt: '2026-12-10T07:10:00.000Z' };
    for (const a of [a3, a1, a2]) await sink.append(a);
    await expect(sink.append(a1)).rejects.toThrow(/HTTP 412/);
    const put = b.objects.get(anchorKey('prod/', a1));
    expect(put?.headers['x-amz-object-lock-mode']).toBe('COMPLIANCE');
    expect(put?.headers['x-amz-object-lock-retain-until-date']).toBe('2033-12-08T08:00:00.000Z');
    expect(put?.headers['content-md5']).toMatch(/==$/);
    expect(await sink.readAll()).toEqual([a1, a2, a3]); // 3 objects over 2 pages
  });

  it('refuses a foreign object under the prefix', async () => {
    const b = fakeBucket();
    b.objects.set('prod/notes.txt', { body: '', headers: {} });
    const sink = new S3ObjectLockAnchorSink({ bucket: 'anchors-bucket', region: 'af-south-1', endpoint: 'https://s3.example.test', credentials: { accessKeyId: 'AK', secretAccessKey: 'SK' }, prefix: 'prod/', fetch: b.fetch });
    await expect(sink.readAll()).rejects.toThrow(/unexpected object/);
  });

  it('keys round-trip; env wiring is all-or-nothing', () => {
    const a = { seq: '12345', hash: H('d'), anchoredAt: '2026-12-10T08:00:00.000Z' };
    expect(anchorFromKey(anchorKey('x/', a))).toEqual(a);
    expect(anchorFromKey('x/garbage.json')).toBeNull();
    expect(s3AnchorSinkFromEnv({})).toBeNull();
    expect(() => s3AnchorSinkFromEnv({ CHEMA_AUDIT_S3_BUCKET: 'b' })).toThrow(/needs/);
    expect(s3AnchorSinkFromEnv({ CHEMA_AUDIT_S3_BUCKET: 'b', CHEMA_AUDIT_S3_REGION: 'r', CHEMA_AUDIT_S3_ACCESS_KEY_ID: 'a', CHEMA_AUDIT_S3_SECRET_ACCESS_KEY: 's' })).toBeInstanceOf(S3ObjectLockAnchorSink);
  });
});
