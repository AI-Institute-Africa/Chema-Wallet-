// ClamAV adapter against a fake clamd speaking INSTREAM.
import { createServer, type Server } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { ClamdScanner, MockMalwareScanner, UnavailableScanner, chooseScanner, parseClamdReply } from '..';

let server: Server | undefined;
afterEach(() => {
  server?.close();
  server = undefined;
});

/** Fake clamd: reassembles INSTREAM chunks and answers FOUND if the payload contains "EVIL". */
function fakeClamd(reply?: string): Promise<number> {
  server = createServer((sock) => {
    let buf = Buffer.alloc(0);
    let body = Buffer.alloc(0);
    let headerSeen = false;
    sock.on('data', (d: Buffer) => {
      buf = Buffer.concat([buf, d]);
      if (!headerSeen) {
        const z = buf.indexOf(0);
        if (z < 0) return;
        expect(buf.subarray(0, z).toString()).toBe('zINSTREAM');
        buf = buf.subarray(z + 1);
        headerSeen = true;
      }
      while (buf.length >= 4) {
        const n = buf.readUInt32BE(0);
        if (n === 0) {
          sock.end(reply ?? (body.includes('EVIL') ? 'stream: Test.Sig FOUND\0' : 'stream: OK\0'));
          return;
        }
        if (buf.length < 4 + n) return;
        body = Buffer.concat([body, buf.subarray(4, 4 + n)]);
        buf = buf.subarray(4 + n);
      }
    });
  });
  return new Promise((resolve) => server!.listen(0, '127.0.0.1', () => resolve((server!.address() as { port: number }).port)));
}

describe('ClamdScanner', () => {
  it('streams in chunks and maps OK / FOUND', async () => {
    const port = await fakeClamd();
    const s = new ClamdScanner({ host: '127.0.0.1', port, chunkBytes: 3 });
    expect(await s.scan(Buffer.from('hello world'))).toBe('CLEAN');
    expect(await s.scan(Buffer.from('xx EVIL xx'))).toBe('INFECTED');
  });

  it('throws on an unexpected reply or no server (document stays unscanned)', async () => {
    const port = await fakeClamd('INSTREAM size limit exceeded. ERROR\0');
    await expect(new ClamdScanner({ host: '127.0.0.1', port }).scan(Buffer.from('a'))).rejects.toThrow(/unexpected reply/);
    await expect(new ClamdScanner({ host: '127.0.0.1', port: 1, timeoutMs: 2000 }).scan(Buffer.from('a'))).rejects.toThrow();
  });

  it('parses replies strictly', () => {
    expect(parseClamdReply('stream: OK\0')).toBe('CLEAN');
    expect(parseClamdReply('stream: Eicar-Signature FOUND')).toBe('INFECTED');
    expect(() => parseClamdReply('')).toThrow();
  });

  it('chooseScanner fails closed in production without clamd', async () => {
    expect(chooseScanner({ CHEMA_CLAMD_HOST: 'clamav' }).scanner).toBeInstanceOf(ClamdScanner);
    const prod = chooseScanner({ NODE_ENV: 'production' });
    expect(prod.scanner).toBeInstanceOf(UnavailableScanner);
    await expect(prod.scanner.scan(Buffer.from('a'))).rejects.toThrow(/not configured/);
    expect(chooseScanner({}).scanner).toBeInstanceOf(MockMalwareScanner);
  });

  it('chooseScanner uses the mock on a declared demo site only, and says so', () => {
    const demo = chooseScanner({ NODE_ENV: 'production', CHEMA_DEPLOYMENT: 'demo' });
    expect(demo.scanner).toBeInstanceOf(MockMalwareScanner);
    expect(demo.warning).toMatch(/DEMO SITE.*NOT virus-scanned/);
    expect(chooseScanner({ NODE_ENV: 'production', CHEMA_DEPLOYMENT: 'staging' }).scanner).toBeInstanceOf(UnavailableScanner);
    // A configured clamd always wins, demo or not.
    expect(chooseScanner({ NODE_ENV: 'production', CHEMA_DEPLOYMENT: 'demo', CHEMA_CLAMD_HOST: 'clamav' }).scanner).toBeInstanceOf(ClamdScanner);
  });
});
