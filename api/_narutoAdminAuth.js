import crypto from 'node:crypto';

export const NARUTO_VAULT_COOKIE = 'tb_naruto_vault';
const VAULT_TTL_SECONDS = 4 * 60 * 60; // 4 hours

export function timingSafeEqualStr(a, b) {
  const bufA = Buffer.from(String(a || ''), 'utf8');
  const bufB = Buffer.from(String(b || ''), 'utf8');
  if (bufA.length === 0 || bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export function getBoldLabEnv() {
  const supabaseUrl = String(process.env.BOLDLAB_SUPABASE_URL || process.env.SUPABASE_URL || '').replace(/\/+$/, '');
  const serviceKey = String(process.env.BOLDLAB_SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
  const adminEmail = String(process.env.ADMIN_EMAIL || '').trim().toLowerCase();
  const adminSecret = String(process.env.ADMIN_SECRET_PASSWORD || '');
  return { supabaseUrl, serviceKey, adminEmail, adminSecret };
}

function signPayload(payloadB64, secret) {
  return crypto.createHmac('sha256', secret).update(payloadB64).digest('base64url');
}

export function createVaultCookieHeader(email) {
  const { adminSecret } = getBoldLabEnv();
  const exp = Date.now() + VAULT_TTL_SECONDS * 1000;
  const payloadB64 = Buffer.from(JSON.stringify({ email: email.toLowerCase(), exp }), 'utf8').toString('base64url');
  const sig = signPayload(payloadB64, adminSecret);
  const isProd = process.env.NODE_ENV === 'production' || Boolean(process.env.VERCEL);
  return `${NARUTO_VAULT_COOKIE}=${payloadB64}.${sig}; HttpOnly; ${isProd ? 'Secure; ' : ''}SameSite=Strict; Path=/; Max-Age=${VAULT_TTL_SECONDS}`;
}

export function clearVaultCookieHeader() {
  const isProd = process.env.NODE_ENV === 'production' || Boolean(process.env.VERCEL);
  return `${NARUTO_VAULT_COOKIE}=; HttpOnly; ${isProd ? 'Secure; ' : ''}SameSite=Strict; Path=/; Max-Age=0`;
}

export function parseCookies(req) {
  const header = String(req.headers.cookie || '');
  const out = {};
  header.split(';').forEach((part) => {
    const idx = part.indexOf('=');
    if (idx > 0) {
      out[part.slice(0, idx).trim()] = decodeURIComponent(part.slice(idx + 1).trim());
    }
  });
  return out;
}

export function verifyVaultCookie(req) {
  const { adminEmail, adminSecret } = getBoldLabEnv();
  if (!adminEmail || !adminSecret) return false;

  const cookies = parseCookies(req);
  const raw = cookies[NARUTO_VAULT_COOKIE];
  if (!raw || !raw.includes('.')) return false;

  const [payloadB64, sig] = raw.split('.');
  const expectedSig = signPayload(payloadB64, adminSecret);
  if (!timingSafeEqualStr(sig, expectedSig)) return false;

  try {
    const parsed = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
    if (!parsed || !parsed.exp || Date.now() > Number(parsed.exp)) return false;
    return String(parsed.email || '').toLowerCase() === adminEmail;
  } catch {
    return false;
  }
}
