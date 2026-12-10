// A random per-browser id sent as `x-device-id` on authenticated calls. The API
// records it at sign-in and, where binding is on (staff always; customers with
// `security.bind_customer_device`), refuses the session from any other device.
// It identifies a browser profile, not a person, and is never shown anywhere.
import type { Fetch } from './api';

const KEY = 'chema.device';
const SHAPE = /^[0-9a-f-]{36}$/;

export function deviceId(storage: Pick<Storage, 'getItem' | 'setItem'> | null = typeof window === 'undefined' ? null : window.localStorage): string | null {
  if (!storage) return null;
  try {
    const have = storage.getItem(KEY);
    if (have && SHAPE.test(have)) return have;
    const fresh = crypto.randomUUID();
    storage.setItem(KEY, fresh);
    return fresh;
  } catch {
    // Storage blocked (private mode): no id, so no binding for this session.
    return null;
  }
}

/** fetch with the device header added (existing headers kept). */
export function withDevice(inner: Fetch, id: () => string | null = () => deviceId()): Fetch {
  return (input, init = {}) => {
    const d = id();
    if (!d) return inner(input, init);
    const headers = new Headers(init.headers);
    headers.set('x-device-id', d);
    return inner(input, { ...init, headers });
  };
}

export const deviceFetch: Fetch = withDevice((input, init) => fetch(input, init));
