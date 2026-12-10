'use client';
// Who manages this wallet (docs/02 mandate changes): request a change with an
// authority document + one-time code; a second family member agrees; the
// verification team checks the document; the requester completes it. Every
// step is re-checked by the server; the buttons here are only hints.
import { t } from '@chema/shared/i18n';
import { useParams } from 'next/navigation';
import { useState } from 'react';
import { ApiError } from '../../../../lib/api';
import { MANDATE_KINDS, explainError, mandateAction, mandateActions, msgFor, type MandateKind, type WalletPerson } from '../../../../lib/family';
import { FamilyNav, Page, Status, StepUp, useLoad } from '../../../../lib/family-ui';
import { family } from '../../../../lib/session';
import { DEMO_SAMPLES } from '../../../../lib/demo';
import { DemoNote, useDemoFill } from '../../../../lib/demo-ui';

const ACCEPT = 'application/pdf,image/jpeg,image/png';
const E164 = /^\+[1-9][0-9]{6,14}$/;

function personLabel(p: WalletPerson): string {
  const roles = p.roles.map((r) => msgFor('fam.mandate.role', r, 'fam.mandate.role.other')).join(', ');
  return `${p.name ?? t('fam.mandate.unnamed')} (${roles})`;
}

export default function Mandate() {
  const { id } = useParams<{ id: string }>();
  const me = useLoad(() => family.me(), []);
  const people = useLoad(() => family.people(id), [id]);
  const changes = useLoad(() => family.mandateChanges(id), [id]);
  const [kind, setKind] = useState<MandateKind>('ADD_APPROVER');
  const [phone, setPhone] = useState('');
  const [approverId, setApproverId] = useState('');
  const [reason, setReason] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [docId, setDocId] = useState<string | null>(null);
  const [escalateFor, setEscalateFor] = useState<string | null>(null);
  const [escalateReason, setEscalateReason] = useState('');
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [demo, hideDemo] = useDemoFill(() => { setPhone(DEMO_SAMPLES.mandate.phone); setReason(DEMO_SAMPLES.mandate.reason); });

  const approvers = (people.data ?? []).filter((p) => p.roles.includes('APPROVER'));
  const target = kind === 'REMOVE_APPROVER' ? approverId !== '' : E164.test(phone.trim());
  const ready = target && reason.trim().length >= 10 && (file !== null || docId !== null);

  async function run(fn: () => Promise<unknown>, done: string) {
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      await fn();
      setMessage(done);
      changes.reload();
      people.reload();
    } catch (e) {
      setError(explainError(e));
    } finally {
      setBusy(false);
    }
  }

  async function submit(stepUpToken: string) {
    setConfirming(false);
    setBusy(true);
    setError(null);
    try {
      // Upload once; a retry after "still being scanned" reuses the same document.
      let doc = docId;
      if (!doc && file) {
        doc = (await family.uploadDocument(id, 'MANDATE', file.type, new Uint8Array(await file.arrayBuffer()))).id;
        setDocId(doc);
      }
      await family.requestMandateChange(
        id,
        {
          kind,
          reason: reason.trim(),
          evidenceDocs: doc ? [doc] : [],
          ...(kind === 'REPLACE_ADMIN' ? { newAdminPhone: phone.trim() } : {}),
          ...(kind === 'ADD_APPROVER' ? { approverPhone: phone.trim() } : {}),
          ...(kind === 'REMOVE_APPROVER' ? { approverPersonId: approverId } : {}),
        },
        stepUpToken,
      );
      setMessage(t('fam.mandate.requested'));
      setPhone('');
      setApproverId('');
      setReason('');
      setFile(null);
      setDocId(null);
      changes.reload();
    } catch (e) {
      setError(e instanceof ApiError && e.code === 'evidence_not_clean' ? t('fam.mandate.scanning') : explainError(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Page title={t('fam.mandate.title')} walletId={id} intro={t('fam.mandate.intro')}>
      <Status error={error ?? people.error ?? changes.error} message={message} />

      <h2>{t('fam.mandate.people_heading')}</h2>
      <ul className="plain">
        {people.data?.map((p) => <li key={p.personId}>{personLabel(p)}</li>)}
      </ul>

      <h2>{t('fam.mandate.changes_heading')}</h2>
      <ul className="plain" aria-label={t('fam.mandate.changes_heading')}>
        {changes.data?.map((c) => {
          const can = me.data ? mandateActions(c, me.data.personId) : { decide: false, execute: false, escalate: false };
          return (
            <li key={c.id} className="card">
              <strong>{msgFor('fam.mandate.kind', c.kind, 'fam.mandate.kind.add_approver')}</strong> — {msgFor('fam.mandate.status', c.status, 'fam.mandate.status.pending')}
              <br />
              <span className="muted small">
                {t('fam.mandate.state', {
                  approval: msgFor('fam.mandate.step', c.approval, 'fam.mandate.step.pending'),
                  verifier: msgFor('fam.mandate.step', c.verifier, 'fam.mandate.step.pending'),
                })}
              </span>
              <div>
                {can.decide && (
                  <>
                    <button disabled={busy} onClick={() => void run(() => family.decideApproval(c.approvalId, 'APPROVED'), t('fam.mandate.decided'))}>
                      {t('fam.mandate.approve')}
                    </button>{' '}
                    <button className="secondary" disabled={busy} onClick={() => void run(() => family.decideApproval(c.approvalId, 'REJECTED'), t('fam.mandate.decided'))}>
                      {t('fam.mandate.decline')}
                    </button>
                  </>
                )}
                {can.execute && (
                  <button disabled={busy} onClick={() => void run(() => family.executeMandateChange(c.id), t('fam.mandate.executed'))}>
                    {t('fam.mandate.execute')}
                  </button>
                )}
                {can.escalate && escalateFor !== c.id && (
                  <button className="secondary" disabled={busy} onClick={() => setEscalateFor(c.id)}>
                    {t('fam.mandate.escalate')}
                  </button>
                )}
                {escalateFor === c.id && (
                  <>
                    <label htmlFor={`esc-${c.id}`}>{t('fam.mandate.escalate_reason')}</label>
                    <textarea id={`esc-${c.id}`} maxLength={500} value={escalateReason} onChange={(e) => setEscalateReason(e.target.value)} />
                    <button
                      disabled={busy || escalateReason.trim().length < 10}
                      onClick={() =>
                        void run(async () => {
                          await family.escalateApproval(c.approvalId, escalateReason.trim());
                          setEscalateFor(null);
                          setEscalateReason('');
                        }, t('fam.mandate.escalated'))
                      }
                    >
                      {t('fam.mandate.escalate')}
                    </button>
                  </>
                )}
              </div>
            </li>
          );
        })}
        {changes.data?.length === 0 && <li className="muted">{t('fam.none')}</li>}
      </ul>

      <div className="card">
        <h2>{t('fam.mandate.request_heading')}</h2>
        <DemoNote shown={demo} onClear={() => { setPhone(''); setReason(''); hideDemo(); }} />
        <label htmlFor="kind">{t('fam.mandate.kind')}</label>
        <select id="kind" value={kind} onChange={(e) => setKind(e.target.value as MandateKind)}>
          {MANDATE_KINDS.map((k) => (
            <option key={k} value={k}>
              {msgFor('fam.mandate.kind', k, 'fam.mandate.kind.add_approver')}
            </option>
          ))}
        </select>
        {kind === 'REMOVE_APPROVER' ? (
          <>
            <label htmlFor="approver">{t('fam.mandate.approver')}</label>
            <select id="approver" value={approverId} onChange={(e) => setApproverId(e.target.value)}>
              <option value="">—</option>
              {approvers.map((p) => (
                <option key={p.personId} value={p.personId}>
                  {personLabel(p)}
                </option>
              ))}
            </select>
          </>
        ) : (
          <>
            <label htmlFor="phone">{t('fam.mandate.phone')}</label>
            <input id="phone" inputMode="tel" maxLength={16} value={phone} onChange={(e) => setPhone(e.target.value)} />
          </>
        )}
        <label htmlFor="reason">{t('fam.mandate.reason')}</label>
        <textarea id="reason" maxLength={2000} value={reason} onChange={(e) => setReason(e.target.value)} />
        <label htmlFor="evidence">{t('fam.mandate.evidence')}</label>
        <input
          id="evidence"
          type="file"
          accept={ACCEPT}
          onChange={(e) => {
            setFile(e.target.files?.[0] ?? null);
            setDocId(null);
          }}
        />
        {!confirming && (
          <button onClick={() => setConfirming(true)} disabled={!ready || busy}>
            {t('fam.mandate.submit')}
          </button>
        )}
      </div>
      {confirming && <StepUp target={{ action: mandateAction(kind), subjectType: 'wallet', subjectId: id }} onToken={(tok) => void submit(tok)} onCancel={() => setConfirming(false)} />}
      <FamilyNav walletId={id} />
    </Page>
  );
}
