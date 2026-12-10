// ClamAV adapter: clamd INSTREAM over TCP. Any transport or protocol problem
// throws, so the document stays unscanned (never usable) and the worker job
// retries. Only "stream: OK" is CLEAN; "... FOUND" is INFECTED.
import { createConnection } from 'node:net';
import { MockMalwareScanner, type MalwareScanner, type ScanResult } from './store';

export interface ClamdOptions {
  host: string;
  port?: number;
  /** Whole-scan deadline. */
  timeoutMs?: number;
  /** Bytes per INSTREAM chunk (must stay under clamd's StreamMaxLength). */
  chunkBytes?: number;
}

export class ClamdScanner implements MalwareScanner {
  private readonly port: number;
  private readonly timeoutMs: number;
  private readonly chunkBytes: number;

  constructor(private readonly opts: ClamdOptions) {
    this.port = opts.port ?? 3310;
    this.timeoutMs = opts.timeoutMs ?? 30_000;
    this.chunkBytes = opts.chunkBytes ?? 64 * 1024;
  }

  scan(plaintext: Buffer): Promise<ScanResult> {
    return new Promise<ScanResult>((resolve, reject) => {
      const socket = createConnection({ host: this.opts.host, port: this.port });
      const replies: Buffer[] = [];
      let settled = false;
      const done = (err: Error | null, result?: ScanResult) => {
        if (settled) return;
        settled = true;
        socket.destroy();
        if (err) reject(err);
        else resolve(result as ScanResult);
      };
      socket.setTimeout(this.timeoutMs, () => done(new Error('clamd timeout')));
      socket.on('error', (err) => done(err));
      socket.on('data', (d: Buffer) => replies.push(d));
      socket.on('end', () => {
        try {
          done(null, parseClamdReply(Buffer.concat(replies).toString('utf8')));
        } catch (err) {
          done(err as Error);
        }
      });
      socket.on('connect', () => {
        socket.write('zINSTREAM\0');
        for (let i = 0; i < plaintext.length; i += this.chunkBytes) {
          const chunk = plaintext.subarray(i, i + this.chunkBytes);
          const len = Buffer.alloc(4);
          len.writeUInt32BE(chunk.length);
          socket.write(len);
          socket.write(chunk);
        }
        socket.end(Buffer.alloc(4)); // zero-length chunk ends the stream
      });
    });
  }
}

/** "stream: OK" ⇒ CLEAN; "stream: <sig> FOUND" ⇒ INFECTED; anything else (incl. size limit) throws. */
export function parseClamdReply(raw: string): ScanResult {
  const reply = raw.replace(/\0/g, '').trim();
  if (/^stream: OK$/.test(reply)) return 'CLEAN';
  if (/^stream: .+ FOUND$/.test(reply)) return 'INFECTED';
  throw new Error(`clamd: unexpected reply ${JSON.stringify(reply.slice(0, 120))}`);
}

/** Scanner used when production has no clamd configured: every scan fails, so no upload becomes usable. */
export class UnavailableScanner implements MalwareScanner {
  scan(): Promise<ScanResult> {
    return Promise.reject(new Error('malware scanner not configured (CHEMA_CLAMD_HOST)'));
  }
}

/**
 * CHEMA_CLAMD_HOST[:CHEMA_CLAMD_PORT] ⇒ ClamAV. Otherwise the mock outside
 * production or on a declared demo site, and a fail-closed scanner in production.
 */
export function chooseScanner(env: Record<string, string | undefined>): { scanner: MalwareScanner; warning?: string } {
  const host = env['CHEMA_CLAMD_HOST']?.trim();
  if (host) {
    const port = Number.parseInt(env['CHEMA_CLAMD_PORT'] ?? '', 10);
    return { scanner: new ClamdScanner({ host, ...(port > 0 ? { port } : {}) }) };
  }
  // A declared demo site (CHEMA_DEPLOYMENT=demo, docs/deploy.md) has no ClamAV and no real customers: mock, loudly.
  if (env['NODE_ENV'] === 'production' && env['CHEMA_DEPLOYMENT'] === 'demo') {
    return { scanner: new MockMalwareScanner(), warning: 'DEMO SITE: uploads are NOT virus-scanned (mock scanner); never use this for real documents' };
  }
  if (env['NODE_ENV'] === 'production') {
    return { scanner: new UnavailableScanner(), warning: 'CHEMA_CLAMD_HOST unset: uploads will stay unscanned and unusable' };
  }
  return { scanner: new MockMalwareScanner(), warning: 'mock malware scanner (development only)' };
}
