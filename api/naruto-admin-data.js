import { getBoldLabEnv, verifyVaultCookie } from './_narutoAdminAuth.js';

async function supaRest(supabaseUrl, serviceKey, path, options = {}) {
  const res = await fetch(`${supabaseUrl}/rest/v1/${path}`, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      apikey: serviceKey,
      Authorization: `Bearer ${serviceKey}`,
      ...(options.headers || {})
    },
    signal: AbortSignal.timeout(10000)
  });
  const text = await res.text();
  const json = text ? JSON.parse(text) : null;
  if (!res.ok) {
    throw new Error(json?.message || `Supabase REST ${res.status}`);
  }
  return json;
}

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');

  if (req.method === 'OPTIONS') return res.status(200).end();

  const { supabaseUrl, serviceKey } = getBoldLabEnv();
  if (!supabaseUrl || !serviceKey) {
    return res.status(500).json({ error: 'Bold Lab Supabase env vars are not configured.' });
  }

  if (!verifyVaultCookie(req)) {
    return res.status(401).json({ error: 'Vault locked. Please authenticate at /narutofueladmin.' });
  }

  try {
    if (req.method === 'POST') {
      const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
      const targetUserId = String(body.userId || '').trim();
      const action = String(body.action || '').trim();

      if (!targetUserId) return res.status(400).json({ error: 'userId is required' });

      const rows = await supaRest(
        supabaseUrl,
        serviceKey,
        `profiles?user_id=eq.${encodeURIComponent(targetUserId)}&select=user_id,ai_credits_remaining,plan_tier,plan_expires_at&limit=1`
      );
      const targetProfile = rows?.[0];
      if (!targetProfile) {
        return res.status(404).json({ error: 'Target user profile not found' });
      }

      const currentCredits = Number(targetProfile.ai_credits_remaining) || 0;
      const updates = { updated_at: new Date().toISOString() };

      if (action === 'add_30_credits') {
        updates.ai_credits_remaining = currentCredits + 30;
      } else if (action === 'add_100_credits') {
        updates.ai_credits_remaining = currentCredits + 100;
      } else if (action === 'grant_30d_vip') {
        updates.plan_tier = 'vip';
        updates.plan_expires_at = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();
      } else {
        return res.status(400).json({ error: 'Unknown admin action' });
      }

      const updated = await supaRest(
        supabaseUrl,
        serviceKey,
        `profiles?user_id=eq.${encodeURIComponent(targetUserId)}`,
        {
          method: 'PATCH',
          headers: { Prefer: 'return=representation' },
          body: JSON.stringify(updates)
        }
      );

      return res.status(200).json({ success: true, profile: updated?.[0] || null });
    }

    if (req.method === 'GET') {
      const [profiles, usageLogs, foodLogs] = await Promise.all([
        supaRest(
          supabaseUrl,
          serviceKey,
          'profiles?select=user_id,full_name,email,plan_tier,plan_expires_at,ai_credits_remaining,created_at,updated_at&order=created_at.desc'
        ),
        supaRest(
          supabaseUrl,
          serviceKey,
          'ai_usage_logs?select=user_id,input_type,resolution_source,model_used,latency_ms,estimated_cost_inr,created_at&order=created_at.desc&limit=10000'
        ),
        supaRest(
          supabaseUrl,
          serviceKey,
          'food_logs?select=user_id,created_at&order=created_at.desc&limit=20000'
        )
      ]);

      const now = Date.now();
      const dayMs = 24 * 60 * 60 * 1000;
      const weekMs = 7 * dayMs;

      const foodCountByUser = {};
      const lastFoodByUser = {};
      (foodLogs || []).forEach((f) => {
        if (!f.user_id) return;
        foodCountByUser[f.user_id] = (foodCountByUser[f.user_id] || 0) + 1;
        if (!lastFoodByUser[f.user_id] || f.created_at > lastFoodByUser[f.user_id]) {
          lastFoodByUser[f.user_id] = f.created_at;
        }
      });

      const statsByUser = {};
      let pantryHits = 0;
      let geminiCalls = 0;
      let anthropicCalls = 0;
      let openaiCalls = 0;
      let failedCalls = 0;
      let totalCostInr = 0;

      (usageLogs || []).forEach((log) => {
        const src = log.resolution_source;
        const cost = Number(log.estimated_cost_inr) || 0;
        totalCostInr += cost;

        if (src === 'pantry_cache') pantryHits += 1;
        else if (src === 'gemini') geminiCalls += 1;
        else if (src === 'anthropic') anthropicCalls += 1;
        else if (src === 'openai') openaiCalls += 1;
        else if (src === 'failed') failedCalls += 1;

        if (!log.user_id) return;
        if (!statsByUser[log.user_id]) {
          statsByUser[log.user_id] = {
            pantryHits: 0,
            aiTextCalls: 0,
            aiPhotoCalls: 0,
            estCostInr: 0,
            lastActive: null
          };
        }
        const st = statsByUser[log.user_id];
        if (src === 'pantry_cache') st.pantryHits += 1;
        else if (src !== 'failed') {
          if (log.input_type === 'photo') st.aiPhotoCalls += 1;
          else st.aiTextCalls += 1;
        }
        st.estCostInr += cost;
        if (!st.lastActive || log.created_at > st.lastActive) {
          st.lastActive = log.created_at;
        }
      });

      let active24h = 0;
      let active7d = 0;

      const users = (profiles || []).map((p) => {
        const st = statsByUser[p.user_id] || {
          pantryHits: 0,
          aiTextCalls: 0,
          aiPhotoCalls: 0,
          estCostInr: 0,
          lastActive: null
        };
        const lastFood = lastFoodByUser[p.user_id] || null;
        const candidates = [st.lastActive, lastFood, p.updated_at].filter(Boolean);
        const lastActive = candidates.length > 0 ? candidates.sort().reverse()[0] : p.created_at;
        const lastMs = lastActive ? new Date(lastActive).getTime() : 0;

        if (lastMs && now - lastMs <= dayMs) active24h += 1;
        if (lastMs && now - lastMs <= weekMs) active7d += 1;

        return {
          user_id: p.user_id,
          full_name: p.full_name || 'Athlete',
          email: p.email || '',
          plan_tier: p.plan_tier || 'trial',
          plan_expires_at: p.plan_expires_at || null,
          ai_credits_remaining: Number.isFinite(Number(p.ai_credits_remaining)) ? Number(p.ai_credits_remaining) : 30,
          total_foods_logged: foodCountByUser[p.user_id] || 0,
          pantry_hits: st.pantryHits,
          ai_text_calls: st.aiTextCalls,
          ai_photo_calls: st.aiPhotoCalls,
          est_cost_inr: Math.round(st.estCostInr * 100) / 100,
          last_active: lastActive
        };
      });

      const totalLogs = (usageLogs || []).length;
      const pantryHitRatePct = totalLogs > 0 ? Math.round((pantryHits / totalLogs) * 1000) / 10 : 0;

      return res.status(200).json({
        kpis: {
          totalUsers: users.length,
          active24h,
          active7d,
          totalLogs,
          pantryHits,
          pantryHitRatePct,
          geminiCalls,
          anthropicCalls,
          openaiCalls,
          failedCalls,
          totalCostInr: Math.round(totalCostInr * 100) / 100
        },
        users
      });
    }

    return res.status(405).json({ error: 'Method not allowed' });
  } catch (err) {
    console.error('[naruto-admin-data] Error:', err);
    return res.status(500).json({ error: err.message || 'Failed to load telemetry' });
  }
}
