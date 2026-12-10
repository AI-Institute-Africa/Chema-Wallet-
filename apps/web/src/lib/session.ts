'use client';
// Browser-side wiring: API base URL + the session token (sessionStorage, so it
// dies with the tab). The token is never put in a URL.
import { createApiClient } from './api';
import { deviceFetch } from './device';
import { createFamilyClient } from './family';

const KEY = 'chema.session';

export function getToken(): string | null {
  try {
    return window.sessionStorage.getItem(KEY);
  } catch {
    return null;
  }
}

export function setToken(token: string | null): void {
  try {
    if (token) window.sessionStorage.setItem(KEY, token);
    else window.sessionStorage.removeItem(KEY);
  } catch {
    // Storage unavailable (private mode): the user signs in again next time.
  }
}

// Signed-in calls carry the device id (session binding, see device.ts).
export const api = createApiClient({
  baseUrl: process.env['NEXT_PUBLIC_API_URL'] ?? 'http://localhost:7600',
  token: getToken,
  fetch: deviceFetch,
});

export const family = createFamilyClient({
  baseUrl: process.env['NEXT_PUBLIC_API_URL'] ?? 'http://localhost:7600',
  token: getToken,
  fetch: deviceFetch,
});

export { deviceFetch };
