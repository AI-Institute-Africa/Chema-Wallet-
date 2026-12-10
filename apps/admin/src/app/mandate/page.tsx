'use client';
// Mandate-change verification queue (`GET /admin/queues/mandate-changes`):
// PENDING changes still waiting for the verifier. Verifiers see their assigned
// wallets; oversight roles see all. Opening one re-authorises on `mandate.verify`.
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { isUuid } from '../../lib/portal';
import { Shell, Table, useLoad } from '../../lib/ui';

export default function MandateQueue() {
  const router = useRouter();
  const { data, error } = useLoad<unknown>('/admin/queues/mandate-changes');
  const [id, setId] = useState('');
  const rows = Array.isArray(data) ? (data as Record<string, unknown>[]) : [];
  return (
    <Shell title="Mandate changes">
      <p className="muted small">
        A change to who manages a wallet needs a family checker AND an assigned community verifier who is not a party. The family requester then completes it in the
        family app; staff cannot execute it.
      </p>
      <h2>Awaiting verification</h2>
      {error && <p className="muted small">Mandate queue not available to your role ({error}). Open a change by id instead.</p>}
      {data !== null && (
        <Table
          rows={rows}
          columns={['kind', 'walletId', 'requestedAt', 'checkerDecision', 'evidenceCount']}
          actions={(r) => <Link href={`/mandate/${String(r['changeId'])}`}>Open</Link>}
        />
      )}
      <div className="card">
        <label htmlFor="change">Open a change by id</label>
        <div className="row">
          <input id="change" value={id} onChange={(e) => setId(e.target.value)} placeholder="mandate change id (uuid)" />
        </div>
        <button disabled={!isUuid(id)} onClick={() => router.push(`/mandate/${id.trim()}`)}>
          Open
        </button>
      </div>
    </Shell>
  );
}
