'use client';
// Full contributor ID check (above the light-KYC ceiling). Own submission only;
// a Fidelity reviewer decides. The ID number goes to the API once and is kept
// only as a keyed hash there. Never asks for a PIN, password or code.
import { t, type MessageKey } from '@chema/shared/i18n';
import { useEffect, useState, type FormEvent } from 'react';
import { ApiError } from '../../lib/api';
import { kycStatusKey } from '../../lib/family';
import { DEMO_SAMPLES } from '../../lib/demo';
import { DemoNote, useDemoFill } from '../../lib/demo-ui';
import { useLoad } from '../../lib/family-ui';
import { family, getToken } from '../../lib/session';

const ACCEPT = 'image/png,image/jpeg,application/pdf';

function errorKey(err: unknown): MessageKey {
  if (err instanceof ApiError) {
    if (err.status === 401) return 'kyc.signin';
    if (err.code === 'kyc_not_open') return 'kyc.not_open';
    if (err.code === 'document_not_clean') return 'kyc.scanning';
    if (err.code === 'check_already_open') return 'kyc.already_open';
  }
  return 'kyc.failed';
}

export default function IdCheck() {
  const [signedIn, setSignedIn] = useState(false);
  // Read the session after hydration (the page is prerendered without one).
  useEffect(() => setSignedIn(getToken() !== null), []);
  const { data: checks, reload } = useLoad(signedIn ? () => family.kycChecks() : null, [signedIn]);
  const [fullName, setFullName] = useState('');
  const [idNumber, setIdNumber] = useState('');
  const [file, setFile] = useState<File | null>(null);
  // Keep the uploaded document between retries (the virus scan may still be running).
  const [docId, setDocId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<MessageKey | null>(null);
  const [demo, hideDemo] = useDemoFill(() => { setFullName(DEMO_SAMPLES.idCheck.fullName); setIdNumber(DEMO_SAMPLES.idCheck.idNumber); });

  const latest = checks?.[0];
  const canSubmit = latest?.status !== 'PENDING' && latest?.status !== 'APPROVED';

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setMessage(null);
    try {
      let doc = docId;
      if (!doc && file) {
        doc = (await family.uploadOwnId(file.type, new Uint8Array(await file.arrayBuffer()))).id;
        setDocId(doc);
      }
      if (!doc) return;
      await family.submitKyc(doc, idNumber, fullName);
      setIdNumber('');
      setMessage('kyc.sent');
      reload();
    } catch (err) {
      setMessage(errorKey(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <main>
      <h1>{t('kyc.title')}</h1>
      <p className="muted">{t('kyc.intro')}</p>
      {!signedIn ? (
        <p className="card">{t('kyc.signin')}</p>
      ) : (
        <>
          {checks && (
            <p className="card" role="status">
              {t(kycStatusKey(checks))}
              {latest?.status === 'REJECTED' && latest.reasonCode && latest.reasonCode !== 'ID_VERIFIED' ? ` ${t(`kyc.reason.${latest.reasonCode}`)}` : ''}
            </p>
          )}
          {canSubmit && (
            <form className="card" onSubmit={onSubmit}>
              <DemoNote shown={demo} onClear={() => { setFullName(''); setIdNumber(''); hideDemo(); }} />
              <label htmlFor="kyc-name">{t('kyc.field.name')}</label>
              <input id="kyc-name" required minLength={2} maxLength={120} autoComplete="name" value={fullName} onChange={(e) => setFullName(e.target.value)} />
              <label htmlFor="kyc-number">{t('kyc.field.number')}</label>
              <input id="kyc-number" required minLength={5} maxLength={30} autoComplete="off" pattern="[A-Za-z0-9 \-]{5,30}" value={idNumber} onChange={(e) => setIdNumber(e.target.value)} />
              <label htmlFor="kyc-file">{t('kyc.field.photo')}</label>
              <input
                id="kyc-file"
                type="file"
                accept={ACCEPT}
                required={docId === null}
                onChange={(e) => {
                  setFile(e.target.files?.[0] ?? null);
                  setDocId(null);
                }}
              />
              <button type="submit" disabled={busy}>{busy ? t('kyc.sending') : t('kyc.submit')}</button>
            </form>
          )}
          {message && <p className={message === 'kyc.sent' ? 'card' : 'error'} role="status">{t(message)}</p>}
        </>
      )}
    </main>
  );
}
