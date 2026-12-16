/**
 * Session for a one-person console.
 *
 * Magic links meant an email provider, a redirect allowlist and an anon key had
 * to be right before the app would open at all. This is one shared password in
 * an environment variable and a signed cookie. No mail is sent, so nothing can
 * rate limit you out of your own dashboard.
 *
 * The cookie carries an expiry and an HMAC over it, keyed by the password, so a
 * cookie cannot be forged or extended without knowing it. Changing the password
 * invalidates every existing session for free.
 *
 * Uses Web Crypto rather than node:crypto because middleware runs on the edge.
 */
export const COOKIE = 'console_session';

/**
 * The Chrome side panel iframes /panel from a chrome-extension:// page, which is
 * cross-site, so the Lax console cookie is never sent there. panel_session is a
 * second cookie, issued by the same password login, that is SameSite None,
 * Secure and Partitioned (keyed to the extension as top-level site). Its
 * signature is scoped to 'panel', and middleware accepts it only on /panel, so
 * it cannot stand in for console_session anywhere else.
 */
export const PANEL_COOKIE = 'panel_session';

/** The only page allowed to frame /panel. Fixed by the key in extension/manifest.json. */
export const PANEL_EXTENSION_ID = process.env.PANEL_EXTENSION_ID || 'eemaegmngfofilfnjjknlhpfoincfbdk';
const DAYS = 30;

const enc = new TextEncoder();

async function key(secret: string) {
  return crypto.subtle.importKey(
    'raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'],
  );
}

const hex = (b: ArrayBuffer) =>
  [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('');

async function sign(payload: string, secret: string) {
  return hex(await crypto.subtle.sign('HMAC', await key(secret), enc.encode(payload)));
}

/** Compare without leaking how much of the value matched. */
function sameString(a: string, b: string) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export async function issue(secret: string, scope = ''): Promise<string> {
  const exp = String(Date.now() + DAYS * 864e5);
  return `${exp}.${await sign(scope + exp, secret)}`;
}

export async function valid(token: string | undefined, secret: string | undefined, scope = '') {
  if (!token || !secret) return false;
  const [exp, sig] = token.split('.');
  if (!exp || !sig) return false;
  if (!Number(exp) || Number(exp) < Date.now()) return false;
  return sameString(sig, await sign(scope + exp, secret));
}

export function checkPassword(given: string, expected: string | undefined) {
  if (!expected) return false;
  return sameString(given, expected);
}

export const cookieOptions = {
  httpOnly: true,
  sameSite: 'lax' as const,
  secure: process.env.NODE_ENV === 'production',
  path: '/',
  maxAge: DAYS * 24 * 60 * 60,
};

export const panelCookieOptions = {
  httpOnly: true,
  sameSite: 'none' as const,
  secure: true,          // Chrome accepts Secure cookies on http://localhost too
  partitioned: true,
  path: '/',
  maxAge: DAYS * 24 * 60 * 60,
};
