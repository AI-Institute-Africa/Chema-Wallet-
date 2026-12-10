// Which OTP provider the running API uses. Real SMS/WhatsApp delivery is D16;
// until then codes go nowhere (MockOtpProvider), unless a developer opts in to
// CHEMA_DEV_OTP_FILE on a non-production process.
import { DemoFixedOtpProvider, DevFileOtpProvider, MockOtpProvider, type OtpProvider } from '@chema/core';

export interface OtpChoice {
  provider: OtpProvider;
  warning: string;
}

export function chooseOtpProvider(env: Record<string, string | undefined>): OtpChoice {
  // Demo: one known code for every sign-in / step-up. Refused in production,
  // unless the deployment itself is declared a demo site (CHEMA_DEPLOYMENT=demo):
  // a hosted showcase on mock rails with no real customers.
  const demo = env['CHEMA_DEMO_OTP_CODE']?.trim();
  const demoSite = env['CHEMA_DEPLOYMENT'] === 'demo';
  if (demo && env['NODE_ENV'] === 'production' && !demoSite) {
    return { provider: new MockOtpProvider(), warning: 'CHEMA_DEMO_OTP_CODE ignored: not allowed with NODE_ENV=production (set CHEMA_DEPLOYMENT=demo only for a demo site); OTP delivery is a MOCK' };
  }
  if (demo) {
    if (!/^[0-9]{6}$/.test(demo)) return { provider: new MockOtpProvider(), warning: 'CHEMA_DEMO_OTP_CODE ignored: must be 6 digits; OTP delivery is a MOCK' };
    const where = demoSite ? 'DEMO SITE (CHEMA_DEPLOYMENT=demo): never use it for real customers or real money' : 'DEMO ONLY';
    return { provider: new DemoFixedOtpProvider(demo), warning: `${where}: every sign-in and step-up code is ${demo}; anyone with a phone number can sign in as that person` };
  }
  const file = env['CHEMA_DEV_OTP_FILE'];
  if (file && env['NODE_ENV'] === 'production') {
    return { provider: new MockOtpProvider(), warning: 'CHEMA_DEV_OTP_FILE ignored: not allowed with NODE_ENV=production; OTP delivery is a MOCK' };
  }
  if (file) {
    return { provider: new DevFileOtpProvider(file), warning: `DEV ONLY: OTP codes are written to ${file}; never use this outside a developer machine` };
  }
  return { provider: new MockOtpProvider(), warning: 'OTP delivery is a MOCK (no real provider configured): codes are not delivered' };
}
