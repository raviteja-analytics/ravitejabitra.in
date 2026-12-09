import React, { useState, useEffect, useMemo } from 'react';
import { motion } from 'framer-motion';
import {
  ShieldAlert,
  Lock,
  Unlock,
  RefreshCw,
  Search,
  Copy,
  Check,
  Users,
  Zap,
  Database,
  IndianRupee,
  ArrowUpDown,
  Crown,
  Plus
} from 'lucide-react';

function formatShortDate(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
}

function formatExpiry(iso) {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
}

export default function NarutoFuelAdminPage() {
  const [checking, setChecking] = useState(true);
  const [unlocked, setUnlocked] = useState(false);

  const [email, setEmail] = useState('');
  const [accountPassword, setAccountPassword] = useState('');
  const [vaultPassword, setVaultPassword] = useState('');
  const [unlocking, setUnlocking] = useState(false);
  const [authError, setAuthError] = useState('');

  const [loadingData, setLoadingData] = useState(false);
  const [dataError, setDataError] = useState('');
  const [kpis, setKpis] = useState(null);
  const [users, setUsers] = useState([]);
  const [range, setRange] = useState('all');
  const [search, setSearch] = useState('');
  const [sortKey, setSortKey] = useState('last_active');
  const [sortDir, setSortDir] = useState('desc');
  const [copiedId, setCopiedId] = useState('');
  const [busyUserId, setBusyUserId] = useState('');
  const [actionMsg, setActionMsg] = useState('');

  const TIMEFRAMES = [
    { id: '1d', label: '1D' },
    { id: '7d', label: '7D' },
    { id: '30d', label: '30D' },
    { id: 'all', label: 'All Time' }
  ];

  const loadTelemetry = async (targetRange = range) => {
    setLoadingData(true);
    setDataError('');
    try {
      const res = await fetch(`/api/naruto-admin?action=stats&range=${encodeURIComponent(targetRange)}`, { credentials: 'same-origin' });
      const json = await res.json();
      if (res.status === 401 || res.status === 403) {
        setUnlocked(false);
        return;
      }
      if (!res.ok) throw new Error(json.error || 'Failed to load telemetry');
      setKpis(json.kpis);
      setUsers(json.users || []);
    } catch (err) {
      setDataError(err.message);
    } finally {
      setLoadingData(false);
    }
  };

  useEffect(() => {
    const checkStatus = async () => {
      try {
        const res = await fetch('/api/naruto-admin?action=status', { credentials: 'same-origin' });
        const json = await res.json();
        if (json.unlocked) {
          setUnlocked(true);
          await loadTelemetry();
        }
      } catch {
        setUnlocked(false);
      } finally {
        setChecking(false);
      }
    };
    checkStatus();
  }, []);

  const handleUnlock = async (e) => {
    e.preventDefault();
    setAuthError('');
    setUnlocking(true);
    try {
      const res = await fetch('/api/naruto-admin', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({ action: 'login', email: email.trim(), accountPassword, vaultPassword })
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Unlock failed');

      setVaultPassword('');
      setAccountPassword('');
      setUnlocked(true);
      await loadTelemetry();
    } catch (err) {
      setAuthError(err.message);
    } finally {
      setUnlocking(false);
    }
  };

  const handleLockVault = async () => {
    await fetch('/api/naruto-admin', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify({ action: 'lock' })
    });
    setUnlocked(false);
    setKpis(null);
    setUsers([]);
  };

  const handleAdminAction = async (userId, action, label) => {
    setBusyUserId(userId);
    setActionMsg('');
    try {
      const res = await fetch('/api/naruto-admin', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({ action: 'topup', userId, op: action })
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Action failed');
      setActionMsg(`Applied "${label}" cleanly.`);
      await loadTelemetry();
    } catch (err) {
      setDataError(err.message);
    } finally {
      setBusyUserId('');
    }
  };

  const handleCopyId = (uid) => {
    navigator.clipboard?.writeText(uid);
    setCopiedId(uid);
    setTimeout(() => setCopiedId(''), 1500);
  };

  const toggleSort = (key) => {
    if (sortKey === key) {
      setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortKey(key);
      setSortDir('desc');
    }
  };

  const filteredSortedUsers = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = q
      ? users.filter(
          (u) =>
            (u.full_name || '').toLowerCase().includes(q) ||
            (u.email || '').toLowerCase().includes(q) ||
            (u.user_id || '').toLowerCase().includes(q)
        )
      : [...users];

    list.sort((a, b) => {
      const va = a[sortKey];
      const vb = b[sortKey];
      let cmp = 0;
      if (typeof va === 'number' && typeof vb === 'number') {
        cmp = va - vb;
      } else {
        cmp = String(va || '').localeCompare(String(vb || ''));
      }
      return sortDir === 'asc' ? cmp : -cmp;
    });
    return list;
  }, [users, search, sortKey, sortDir]);

  if (checking) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[#000000] text-xs font-mono text-neutral-400">
        Verifying Backup Founder Vault...
      </div>
    );
  }

  if (!unlocked) {
    return (
      <div className="min-h-screen flex items-center justify-center px-4 py-12 bg-[#000000]">
        <motion.div
          initial={{ opacity: 0, y: 16 }}
          animate={{ opacity: 1, y: 0 }}
          className="w-full max-w-md p-7 sm:p-8 rounded-3xl bg-[#0b0b0c] border border-red-500/25 shadow-2xl space-y-6"
        >
          <div className="space-y-2.5 text-center">
            <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-[#cc0000]/15 text-[#ff1a1a] border border-[#cc0000]/30 text-[10px] font-mono font-bold uppercase tracking-widest">
              <ShieldAlert className="w-3.5 h-3.5" />
              <span>Bold Lab Backup Console</span>
            </div>
            <h1 className="text-xl font-black text-white">Double-Lock Founder Vault</h1>
            <p className="text-xs text-neutral-400">
              Independent telemetry &amp; credit control connected directly to Bold Lab Supabase.
            </p>
          </div>

          <form onSubmit={handleUnlock} className="space-y-3.5">
            <div>
              <label className="text-[10px] font-mono uppercase text-neutral-400 font-bold block mb-1">
                Admin Email
              </label>
              <input
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="founder@domain.com"
                className="w-full px-3.5 py-2.5 rounded-xl bg-black/60 border border-white/10 text-sm text-white placeholder:text-neutral-600 focus:outline-none focus:border-[#cc0000]"
              />
            </div>

            <div>
              <label className="text-[10px] font-mono uppercase text-neutral-400 font-bold block mb-1">
                Account Password
              </label>
              <input
                type="password"
                required
                value={accountPassword}
                onChange={(e) => setAccountPassword(e.target.value)}
                placeholder="Bold Lab Supabase password"
                className="w-full px-3.5 py-2.5 rounded-xl bg-black/60 border border-white/10 text-sm text-white placeholder:text-neutral-600 focus:outline-none focus:border-[#cc0000]"
              />
            </div>

            <div>
              <label className="text-[10px] font-mono uppercase text-neutral-400 font-bold block mb-1">
                Master Vault Password
              </label>
              <div className="relative">
                <Lock className="w-4 h-4 text-neutral-500 absolute left-3.5 top-1/2 -translate-y-1/2" />
                <input
                  type="password"
                  required
                  value={vaultPassword}
                  onChange={(e) => setVaultPassword(e.target.value)}
                  placeholder="Enter Master Vault Password"
                  className="w-full pl-10 pr-3.5 py-2.5 rounded-xl bg-black/60 border border-white/10 text-sm text-white placeholder:text-neutral-600 focus:outline-none focus:border-[#cc0000]"
                />
              </div>
            </div>

            {authError && (
              <div className="p-3 rounded-xl bg-[#cc0000]/15 border border-[#cc0000]/30 text-xs text-[#ff1a1a] font-semibold">
                {authError}
              </div>
            )}

            <button
              type="submit"
              disabled={unlocking}
              className="w-full py-3 rounded-2xl bg-[#cc0000] hover:bg-[#ff1a1a] text-white font-extrabold uppercase tracking-wider text-xs flex items-center justify-center gap-2 shadow-lg shadow-[#cc0000]/25 disabled:opacity-50"
            >
              <Unlock className="w-4 h-4" />
              <span>{unlocking ? 'Verifying...' : 'Unlock Vault'}</span>
            </button>
          </form>
        </motion.div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[#000000] text-neutral-100 px-4 sm:px-6 py-8">
      <div className="max-w-7xl mx-auto space-y-6">
        <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 border-b border-white/10 pb-5">
          <div className="flex items-center gap-3 flex-wrap">
            <span className="text-lg font-black italic uppercase tracking-tight text-white">
              THE <span className="text-[#E50914]">BOLD</span> LAB
            </span>
            <span className="px-2.5 py-1 rounded-full bg-emerald-500/15 border border-emerald-500/30 text-emerald-400 text-[10px] font-mono font-bold uppercase tracking-widest">
              Backup Telemetry • Unlocked
            </span>
          </div>
          <div className="flex items-center gap-2.5 flex-wrap">
            <div className="inline-flex items-center p-1 rounded-xl bg-zinc-950 border border-white/10">
              {TIMEFRAMES.map((tf) => {
                const active = range === tf.id;
                return (
                  <button
                    key={tf.id}
                    type="button"
                    disabled={loadingData}
                    onClick={() => {
                      setRange(tf.id);
                      loadTelemetry(tf.id);
                    }}
                    className={`px-2.5 py-1 rounded-lg text-[11px] font-mono font-bold transition-colors ${
                      active
                        ? 'bg-[#cc0000] text-white shadow-sm'
                        : 'text-neutral-400 hover:text-white'
                    }`}
                  >
                    {tf.label}
                  </button>
                );
              })}
            </div>
            <button
              onClick={() => loadTelemetry(range)}
              disabled={loadingData}
              className="px-3.5 py-2 rounded-xl bg-white/5 border border-white/10 text-xs font-bold flex items-center gap-1.5 text-neutral-200 hover:border-white/25"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loadingData ? 'animate-spin text-rose-500' : ''}`} />
              <span>Refresh</span>
            </button>
            <button
              onClick={handleLockVault}
              className="px-3.5 py-2 rounded-xl bg-[#cc0000]/20 hover:bg-[#cc0000]/35 border border-[#cc0000]/40 text-xs font-bold text-[#ff1a1a] flex items-center gap-1.5"
            >
              <Lock className="w-3.5 h-3.5" />
              <span>Lock Vault</span>
            </button>
          </div>
        </div>

        {(dataError || actionMsg) && (
          <div
            className={`p-3 rounded-2xl text-xs font-semibold flex items-center justify-between ${
              dataError
                ? 'bg-rose-500/15 border border-rose-500/30 text-rose-400'
                : 'bg-emerald-500/15 border border-emerald-500/30 text-emerald-400'
            }`}
          >
            <span>{dataError || actionMsg}</span>
            <button onClick={() => { setDataError(''); setActionMsg(''); }} className="font-mono text-[10px]">✕</button>
          </div>
        )}

        {kpis && (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="p-5 rounded-3xl bg-[#0b0b0c] border border-white/10 space-y-1.5">
              <div className="flex items-center justify-between text-[11px] font-mono uppercase text-neutral-400">
                <span>Total Logs ({TIMEFRAMES.find((t) => t.id === range)?.label || 'All Time'})</span>
                <Users className="w-4 h-4 text-sky-400" />
              </div>
              <div className="text-2xl font-black font-mono text-white">{kpis.totalLogs.toLocaleString()}</div>
              <div className="text-[11px] font-mono text-neutral-400">
                Users: <b className="text-white">{kpis.totalUsers}</b> • Active: <b className="text-emerald-400">{kpis.active24h}</b> (24h) / <b className="text-sky-400">{kpis.active7d}</b> (7d)
              </div>
            </div>

            <div className="p-5 rounded-3xl bg-[#0b0b0c] border border-white/10 space-y-1.5">
              <div className="flex items-center justify-between text-[11px] font-mono uppercase text-neutral-400">
                <span>Pantry Hits (₹0)</span>
                <Database className="w-4 h-4 text-emerald-400" />
              </div>
              <div className="text-2xl font-black font-mono text-emerald-400">
                {kpis.pantryHits.toLocaleString()}{' '}
                <span className="text-sm font-bold text-emerald-300/80">({kpis.pantryHitRatePct}%)</span>
              </div>
              <div className="text-[11px] font-mono text-neutral-400">
                {kpis.pantryHitRatePct}% cache hit rate • served at ₹0
              </div>
            </div>

            <div className="p-5 rounded-3xl bg-[#0b0b0c] border border-white/10 space-y-1.5">
              <div className="flex items-center justify-between text-[11px] font-mono uppercase text-neutral-400">
                <span>API Calls Breakdown</span>
                <Zap className="w-4 h-4 text-amber-400" />
              </div>
              <div className="text-lg font-black font-mono text-white">
                <span className="text-sky-400">{kpis.geminiCalls}</span> <span className="text-xs font-normal text-neutral-400">Gemini</span> •{' '}
                <span className="text-amber-400">{kpis.anthropicCalls}</span> <span className="text-xs font-normal text-neutral-400">Claude</span>
              </div>
              <div className="text-[11px] font-mono text-neutral-400">
                Failed: <span className="text-rose-400 font-bold">{kpis.failedCalls}</span>
                {kpis.openaiCalls > 0 ? ` • OpenAI: ${kpis.openaiCalls}` : ''}
              </div>
            </div>

            <div className="p-5 rounded-3xl bg-[#0b0b0c] border border-white/10 space-y-1.5">
              <div className="flex items-center justify-between text-[11px] font-mono uppercase text-neutral-400">
                <span>Est. API Spend</span>
                <IndianRupee className="w-4 h-4 text-rose-400" />
              </div>
              <div className="text-2xl font-black font-mono text-white">₹{Number(kpis.totalCostInr || 0).toFixed(2)}</div>
              <div className="text-[11px] font-mono text-neutral-400">
                Window: {TIMEFRAMES.find((t) => t.id === range)?.label || 'All Time'}
              </div>
            </div>
          </div>
        )}

        <div className="p-5 rounded-3xl bg-[#0b0b0c] border border-white/10 space-y-4">
          <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-bold text-white">Per-User Breakdown ({filteredSortedUsers.length})</h2>
              <p className="text-xs text-neutral-400">Click column headers to sort; use 1-click actions to top up credits or grant VIP.</p>
            </div>
            <div className="relative w-full sm:w-72">
              <Search className="w-4 h-4 text-neutral-500 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search name, email, or user ID..."
                className="w-full pl-9 pr-3 py-2 rounded-xl bg-black/60 border border-white/10 text-xs text-white placeholder:text-neutral-500 focus:outline-none focus:border-rose-500"
              />
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-white/10 text-[10px] font-mono uppercase text-neutral-400">
                  {[
                    { key: 'full_name', label: 'User' },
                    { key: 'user_id', label: 'User ID' },
                    { key: 'plan_tier', label: 'Plan & Expiry' },
                    { key: 'ai_credits_remaining', label: 'Credits Left' },
                    { key: 'total_logs', label: 'Total Logs' },
                    { key: 'pantry_hits', label: 'Pantry (₹0)' },
                    { key: 'gemini_calls', label: 'Gemini' },
                    { key: 'claude_calls', label: 'Claude' },
                    { key: 'est_cost_inr', label: 'Est. ₹' },
                    { key: 'last_active', label: 'Last Active' }
                  ].map((col) => (
                    <th key={col.key} className="py-2.5 px-2 whitespace-nowrap">
                      <button
                        type="button"
                        onClick={() => toggleSort(col.key)}
                        className="inline-flex items-center gap-1 hover:text-white transition-colors"
                      >
                        <span>{col.label}</span>
                        <ArrowUpDown className="w-3 h-3 opacity-60" />
                      </button>
                    </th>
                  ))}
                  <th className="py-2.5 px-2 whitespace-nowrap">Admin Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/5">
                {filteredSortedUsers.map((u) => {
                  const expiry = formatExpiry(u.plan_expires_at);
                  const isBusy = busyUserId === u.user_id;
                  return (
                    <tr key={u.user_id} className="hover:bg-white/[0.02]">
                      <td className="py-3 px-2">
                        <div className="font-bold text-white">{u.full_name}</div>
                        <div className="text-[11px] text-neutral-400">{u.email}</div>
                      </td>
                      <td className="py-3 px-2 font-mono text-[11px] text-neutral-400 whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() => handleCopyId(u.user_id)}
                          className="inline-flex items-center gap-1 hover:text-white"
                          title={u.user_id}
                        >
                          <span>{u.user_id.slice(0, 8)}…</span>
                          {copiedId === u.user_id ? (
                            <Check className="w-3 h-3 text-emerald-400" />
                          ) : (
                            <Copy className="w-3 h-3 opacity-60" />
                          )}
                        </button>
                      </td>
                      <td className="py-3 px-2 whitespace-nowrap">
                        <span
                          className={`px-2 py-0.5 rounded-full text-[10px] font-mono font-bold uppercase ${
                            u.plan_tier === 'vip'
                              ? 'bg-amber-500/20 text-amber-400 border border-amber-500/30'
                              : 'bg-neutral-800 text-neutral-300'
                          }`}
                        >
                          {u.plan_tier}
                        </span>
                        {expiry && <div className="text-[10px] font-mono text-neutral-500 mt-0.5">{expiry}</div>}
                      </td>
                      <td className="py-3 px-2 font-mono font-bold text-amber-400">{u.ai_credits_remaining}</td>
                      <td
                        className="py-3 px-2 font-mono text-white"
                        title={`AI Text: ${u.ai_text_calls || 0} • AI Photo: ${u.ai_photo_calls || 0} • Food rows: ${u.total_foods_logged || 0}`}
                      >
                        <div className="font-bold">{u.total_logs ?? 0}</div>
                        {(u.ai_text_calls > 0 || u.ai_photo_calls > 0) && (
                          <div className="text-[10px] text-neutral-500">
                            {u.ai_text_calls || 0}T / {u.ai_photo_calls || 0}P
                          </div>
                        )}
                      </td>
                      <td className="py-3 px-2 font-mono text-emerald-400 font-bold">{u.pantry_hits ?? 0}</td>
                      <td className="py-3 px-2 font-mono text-sky-400 font-bold">{u.gemini_calls ?? 0}</td>
                      <td className="py-3 px-2 font-mono text-amber-400 font-bold">{u.claude_calls ?? 0}</td>
                      <td className="py-3 px-2 font-mono text-white">₹{Number(u.est_cost_inr || 0).toFixed(2)}</td>
                      <td className="py-3 px-2 font-mono text-[11px] text-neutral-400 whitespace-nowrap">
                        {formatShortDate(u.last_active)}
                      </td>
                      <td className="py-3 px-2 whitespace-nowrap">
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => handleAdminAction(u.user_id, 'add_30_credits', '+30 Credits')}
                            className="px-2 py-1 rounded-lg bg-sky-500/15 hover:bg-sky-500/25 border border-sky-500/30 text-sky-400 text-[10px] font-mono font-bold inline-flex items-center gap-0.5 disabled:opacity-50"
                          >
                            <Plus className="w-2.5 h-2.5" />30
                          </button>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => handleAdminAction(u.user_id, 'add_100_credits', '+100 Credits')}
                            className="px-2 py-1 rounded-lg bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/30 text-emerald-400 text-[10px] font-mono font-bold inline-flex items-center gap-0.5 disabled:opacity-50"
                          >
                            <Plus className="w-2.5 h-2.5" />100
                          </button>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => handleAdminAction(u.user_id, 'grant_30d_vip', '30d VIP')}
                            className="px-2 py-1 rounded-lg bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/30 text-amber-400 text-[10px] font-mono font-bold inline-flex items-center gap-1 disabled:opacity-50"
                          >
                            <Crown className="w-2.5 h-2.5" />VIP
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </div>
  );
}
