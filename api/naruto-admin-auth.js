import {
  getBoldLabEnv,
  timingSafeEqualStr,
  createVaultCookieHeader,
  clearVaultCookieHeader,
  verifyVaultCookie
} from './_narutoAdminAuth.js';

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');

  if (req.method === 'OPTIONS') return res.status(200).end();

  const { supabaseUrl, serviceKey, adminEmail, adminSecret } = getBoldLabEnv();
  if (!supabaseUrl || !serviceKey || !adminEmail || !adminSecret) {
    return res.status(500).json({ error: 'Bold Lab Supabase or Admin Vault env vars are not configured.' });
  }

  try {
    if (req.method === 'GET') {
      return res.status(200).json({ unlocked: verifyVaultCookie(req) });
    }

    if (req.method === 'POST') {
      const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
      if (body.action === 'lock') {
        res.setHeader('Set-Cookie', clearVaultCookieHeader());
        return res.status(200).json({ unlocked: false });
      }

      const email = String(body.email || '').trim();
      const accountPassword = String(body.accountPassword || '');
      const vaultPassword = String(body.vaultPassword || '');

      if (!email || !accountPassword || !vaultPassword) {
        return res.status(400).json({ error: 'Admin Email, Account Password, and Master Vault Password are required.' });
      }

      if (!timingSafeEqualStr(vaultPassword, adminSecret)) {
        return res.status(401).json({ error: 'Invalid Master Vault Password.' });
      }

      if (email.toLowerCase() !== adminEmail) {
        return res.status(403).json({ error: 'Forbidden: Account does not match ADMIN_EMAIL.' });
      }

      // Verify Supabase email/password directly against Bold Lab's Supabase Auth
      const authRes = await fetch(`${supabaseUrl}/auth/v1/token?grant_type=password`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          apikey: serviceKey,
          Authorization: `Bearer ${serviceKey}`
        },
        body: JSON.stringify({ email, password: accountPassword }),
        signal: AbortSignal.timeout(8000)
      });

      const authJson = await authRes.json();
      if (!authRes.ok || !authJson?.user?.email) {
        return res.status(401).json({ error: authJson?.error_description || authJson?.msg || 'Invalid Supabase credentials.' });
      }

      if (String(authJson.user.email).toLowerCase() !== adminEmail) {
        return res.status(403).json({ error: 'Forbidden: Account does not match ADMIN_EMAIL.' });
      }

      res.setHeader('Set-Cookie', createVaultCookieHeader(adminEmail));
      return res.status(200).json({ unlocked: true, email: authJson.user.email });
    }

    return res.status(405).json({ error: 'Method not allowed' });
  } catch (err) {
    console.error('[naruto-admin-auth] Error:', err);
    return res.status(500).json({ error: err.message || 'Authentication error' });
  }
}
