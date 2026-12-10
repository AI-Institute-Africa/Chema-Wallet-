'use client';
// OIDC return page: hands the IdP's code + state to the API, which verifies
// the token, requires MFA and maps to an existing staff account. The code is
// removed from the address bar before anything else happens.
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { api, explain, setToken } from '../../../lib/api';

export default function SsoCallback() {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const once = useRef(false);

  useEffect(() => {
    if (once.current) return;
    once.current = true;
    const q = new URLSearchParams(window.location.search);
    window.history.replaceState(null, '', window.location.pathname);
    const code = q.get('code');
    const state = q.get('state');
    if (!code || !state) {
      setError(q.get('error_description') ?? q.get('error') ?? 'Sign-in was cancelled.');
      return;
    }
    api
      .post<{ token: string }>('/staff/auth/sso/callback', { code, state })
      .then((s) => {
        setToken(s.token);
        router.replace('/');
      })
      .catch((err: unknown) => setError(explain(err).startsWith('Your session') ? 'Single sign-on was refused. Your account may not be set up for it, or your identity provider did not confirm a second factor.' : explain(err)));
  }, [router]);

  return (
    <main>
      <h1>Signing in…</h1>
      {error && (
        <>
          <p className="error" role="alert">{error}</p>
          <a href="/login">Back to sign-in</a>
        </>
      )}
    </main>
  );
}
