import React, { useState, useEffect } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import {
  Plus, Download, Upload, RotateCcw, Trash2, Wallet,
  TrendingUp, TrendingDown, CreditCard, Home, ShoppingBag,
  Sparkles, CheckCircle2, X, FolderPlus
} from 'lucide-react';

const STORAGE_KEY = 'rjb_clean_budget_v3';

const DEFAULT_DATA = {
  income: 67000,
  supplements: [
    { id: 1, name: 'Impact Whey Protein Isolate', price: 2800, servings: 30, perDay: 1 },
    { id: 2, name: 'Creatine Monohydrate', price: 899, servings: 83, perDay: 1 },
    { id: 3, name: 'Daily Multivitamins', price: 550, servings: 60, perDay: 1 },
    { id: 4, name: 'Fish Oil Omega-3', price: 750, servings: 60, perDay: 1 }
  ],
  rent: [
    { id: 11, name: 'House Rent', amount: 20000 },
    { id: 12, name: 'Maintenance & Water', amount: 1500 }
  ],
  emis: [
    { id: 21, name: 'Fibe EMI', amount: 12500, emisLeft: 6 }
  ],
  extras: [
    { id: 31, name: 'Running Shoes / Race Registrations', amount: 2500 }
  ],
  customSections: []
};

const formatINR = (num) => '₹' + Math.round(Number(num) || 0).toLocaleString('en-IN');

export default function TrackerPage() {
  const [budget, setBudget] = useState(() => {
    try {
      const saved = localStorage.getItem(STORAGE_KEY);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (parsed && typeof parsed.income !== 'undefined') {
          return {
            ...DEFAULT_DATA,
            ...parsed,
            supplements: Array.isArray(parsed.supplements) ? parsed.supplements : DEFAULT_DATA.supplements,
            rent: Array.isArray(parsed.rent) ? parsed.rent : DEFAULT_DATA.rent,
            emis: Array.isArray(parsed.emis) ? parsed.emis : DEFAULT_DATA.emis,
            extras: Array.isArray(parsed.extras) ? parsed.extras : DEFAULT_DATA.extras,
            customSections: Array.isArray(parsed.customSections) ? parsed.customSections : []
          };
        }
      }
    } catch (e) {
      console.warn('Storage parse error, using defaults:', e);
    }
    return JSON.parse(JSON.stringify(DEFAULT_DATA));
  });

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(budget));
    } catch (e) {}
  }, [budget]);

  // Modals
  const [showSectionModal, setShowSectionModal] = useState(false);
  const [newSecTitle, setNewSecTitle] = useState('');
  const [newSecType, setNewSecType] = useState('standard');

  const [showImportModal, setShowImportModal] = useState(false);
  const [importText, setImportText] = useState('');

  // Checklist state (collapsible secondary)
  const [supplementsChecklist, setSupplementsChecklist] = useState([
    { id: 1, name: 'Whey Protein Isolate', dosage: '1 scoop (30g)', timing: 'Post-Workout / Evening', status: true },
    { id: 2, name: 'Creatine Monohydrate', dosage: '5 grams', timing: 'Daily with water', status: true },
    { id: 3, name: 'Omega-3 Fish Oil (EPA/DHA)', dosage: '2 capsules (1,500 mg)', timing: 'With Lunch', status: true },
    { id: 4, name: 'Vitamin D3 + K2', dosage: '3,000 IU', timing: 'Morning with healthy fats', status: true },
    { id: 5, name: 'Magnesium Glycinate', dosage: '400 mg', timing: '30 mins before sleep', status: false },
    { id: 6, name: 'Zinc Picolinate', dosage: '15 mg', timing: 'With Dinner', status: false }
  ]);

  // ── Calculations ──────────────────────────────────────────────────
  const income = Number(budget.income) || 0;
  const suppTotal = budget.supplements.reduce((sum, s) => sum + (Number(s.price) || 0), 0);
  const rentTotal = budget.rent.reduce((sum, r) => sum + (Number(r.amount) || 0), 0);
  const emiTotal = budget.emis.reduce((sum, e) => sum + (Number(e.amount) || 0), 0);
  const emiPending = budget.emis.reduce((sum, e) => sum + ((Number(e.amount) || 0) * (Number(e.emisLeft) || 0)), 0);
  const extraTotal = budget.extras.reduce((sum, ex) => sum + (Number(ex.amount) || 0), 0);

  let customTotal = 0;
  let customEmiPending = 0;
  budget.customSections.forEach((sec) => {
    (sec.items || []).forEach((it) => {
      if (sec.type === 'nutrition') {
        customTotal += Number(it.price) || 0;
      } else if (sec.type === 'emi') {
        const amt = Number(it.amount) || 0;
        customTotal += amt;
        customEmiPending += amt * (Number(it.emisLeft) || 0);
      } else {
        customTotal += Number(it.amount) || 0;
      }
    });
  });

  const totalBurn = suppTotal + rentTotal + emiTotal + extraTotal + customTotal;
  const totalDebtPending = emiPending + customEmiPending;
  const surplus = income - totalBurn;
  const savingsRate = income > 0 ? ((surplus / income) * 100).toFixed(1) : '0.0';
  const totalItemCount =
    budget.supplements.length +
    budget.rent.length +
    budget.emis.length +
    budget.extras.length +
    budget.customSections.reduce((s, c) => s + (c.items ? c.items.length : 0), 0);

  // ── Updaters ──────────────────────────────────────────────────────
  const updateIncome = (val) => {
    setBudget((prev) => ({ ...prev, income: Math.max(0, Number(val) || 0) }));
  };
  const stepIncome = (delta) => {
    setBudget((prev) => ({ ...prev, income: Math.max(0, (Number(prev.income) || 0) + delta) }));
  };

  // Generic array section helpers
  const addItem = (key, template) => {
    setBudget((prev) => ({
      ...prev,
      [key]: [...prev[key], { ...template, id: Date.now() }]
    }));
  };
  const updateItem = (key, id, field, val) => {
    setBudget((prev) => ({
      ...prev,
      [key]: prev[key].map((item) =>
        item.id === id
          ? { ...item, [field]: field === 'name' ? val : Math.max(0, Number(val) || 0) }
          : item
      )
    }));
  };
  const stepItem = (key, id, field, delta) => {
    setBudget((prev) => ({
      ...prev,
      [key]: prev[key].map((item) =>
        item.id === id
          ? { ...item, [field]: Math.max(0, (Number(item[field]) || 0) + delta) }
          : item
      )
    }));
  };
  const removeItem = (key, id) => {
    setBudget((prev) => ({
      ...prev,
      [key]: prev[key].filter((item) => item.id !== id)
    }));
  };

  // Custom sections
  const createCustomSection = () => {
    const title = newSecTitle.trim();
    if (!title) return;
    const template =
      newSecType === 'nutrition'
        ? { id: Date.now() + 1, name: '', price: 0, servings: 30, perDay: 1 }
        : newSecType === 'emi'
        ? { id: Date.now() + 1, name: '', amount: 0, emisLeft: 6 }
        : { id: Date.now() + 1, name: '', amount: 0 };

    setBudget((prev) => ({
      ...prev,
      customSections: [
        ...prev.customSections,
        { id: 'sec_' + Date.now(), title, type: newSecType, items: [template] }
      ]
    }));
    setNewSecTitle('');
    setNewSecType('standard');
    setShowSectionModal(false);
  };

  const removeCustomSection = (secId) => {
    if (!window.confirm('Delete this custom section?')) return;
    setBudget((prev) => ({
      ...prev,
      customSections: prev.customSections.filter((s) => s.id !== secId)
    }));
  };

  const addCustomItem = (secId) => {
    setBudget((prev) => ({
      ...prev,
      customSections: prev.customSections.map((sec) => {
        if (sec.id !== secId) return sec;
        const template =
          sec.type === 'nutrition'
            ? { id: Date.now(), name: '', price: 0, servings: 30, perDay: 1 }
            : sec.type === 'emi'
            ? { id: Date.now(), name: '', amount: 0, emisLeft: 6 }
            : { id: Date.now(), name: '', amount: 0 };
        return { ...sec, items: [...sec.items, template] };
      })
    }));
  };

  const updateCustomItem = (secId, itemId, field, val) => {
    setBudget((prev) => ({
      ...prev,
      customSections: prev.customSections.map((sec) => {
        if (sec.id !== secId) return sec;
        return {
          ...sec,
          items: sec.items.map((it) =>
            it.id === itemId
              ? { ...it, [field]: field === 'name' ? val : Math.max(0, Number(val) || 0) }
              : it
          )
        };
      })
    }));
  };

  const stepCustomItem = (secId, itemId, field, delta) => {
    setBudget((prev) => ({
      ...prev,
      customSections: prev.customSections.map((sec) => {
        if (sec.id !== secId) return sec;
        return {
          ...sec,
          items: sec.items.map((it) =>
            it.id === itemId
              ? { ...it, [field]: Math.max(0, (Number(it[field]) || 0) + delta) }
              : it
          )
        };
      })
    }));
  };

  const removeCustomItem = (secId, itemId) => {
    setBudget((prev) => ({
      ...prev,
      customSections: prev.customSections.map((sec) =>
        sec.id === secId ? { ...sec, items: sec.items.filter((x) => x.id !== itemId) } : sec
      )
    }));
  };

  // Global actions
  const exportJson = () => {
    const dataStr = 'data:text/json;charset=utf-8,' + encodeURIComponent(JSON.stringify(budget, null, 2));
    const a = document.createElement('a');
    a.setAttribute('href', dataStr);
    a.setAttribute('download', `budget_tracker_${new Date().toISOString().slice(0, 10)}.json`);
    a.click();
  };

  const handleImportJson = () => {
    try {
      const parsed = JSON.parse(importText.trim());
      if (parsed && typeof parsed.income !== 'undefined') {
        setBudget({
          ...DEFAULT_DATA,
          ...parsed,
          customSections: Array.isArray(parsed.customSections) ? parsed.customSections : []
        });
        setShowImportModal(false);
        setImportText('');
      } else {
        alert('Invalid format: JSON does not match expected budget schema.');
      }
    } catch (e) {
      alert('Error parsing JSON: ' + e.message);
    }
  };

  const resetAll = () => {
    if (window.confirm('Reset all budget data back to the default template?')) {
      setBudget(JSON.parse(JSON.stringify(DEFAULT_DATA)));
    }
  };

  const takenCount = supplementsChecklist.filter((s) => s.status).length;

  return (
    <motion.div
      initial={{ opacity: 0, y: 15 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.4 }}
      className="space-y-7 max-w-6xl mx-auto"
    >
      {/* ── HEADER & GLOBAL ACTIONS ───────────────────────────────── */}
      <div className="flex flex-col md:flex-row items-start md:items-end justify-between gap-4">
        <div>
          <div className="inline-flex items-center gap-2 text-xs font-mono font-bold uppercase tracking-wider text-purple-500 bg-purple-500/10 px-3 py-1 rounded-full border border-purple-500/20 mb-2">
            <span>⚡</span> DYNAMIC BUDGET, EMIs & SUPPLEMENTS ENGINE
          </div>
          <h1 className="text-3xl sm:text-4xl font-extrabold tracking-tight text-neutral-900 dark:text-white">
            Monthly Cashflow & Debt Engine
          </h1>
          <p className="text-xs sm:text-sm text-neutral-500 dark:text-neutral-400 mt-1">
            Tracks monthly income, house rent, active loans & EMIs, supplements, food & custom expenses. Auto-saved locally.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            onClick={() => setShowSectionModal(true)}
            className="px-3.5 py-2 rounded-xl text-xs font-bold bg-purple-500 text-white hover:bg-purple-600 transition-colors flex items-center gap-1.5 shadow-sm"
          >
            <FolderPlus className="w-3.5 h-3.5" />
            <span>+ Add Section</span>
          </button>
          <button
            onClick={exportJson}
            className="px-3 py-2 rounded-xl text-xs font-bold bg-white dark:bg-[#1c1c1e] border border-neutral-200 dark:border-neutral-800 text-neutral-700 dark:text-neutral-300 hover:border-purple-500/40 transition-colors flex items-center gap-1.5"
          >
            <Download className="w-3.5 h-3.5" />
            <span>Export</span>
          </button>
          <button
            onClick={() => setShowImportModal(true)}
            className="px-3 py-2 rounded-xl text-xs font-bold bg-white dark:bg-[#1c1c1e] border border-neutral-200 dark:border-neutral-800 text-neutral-700 dark:text-neutral-300 hover:border-purple-500/40 transition-colors flex items-center gap-1.5"
          >
            <Upload className="w-3.5 h-3.5" />
            <span>Import</span>
          </button>
          <button
            onClick={resetAll}
            className="px-3 py-2 rounded-xl text-xs font-bold bg-rose-500/10 border border-rose-500/20 text-rose-600 dark:text-rose-400 hover:bg-rose-500/20 transition-colors flex items-center gap-1.5"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            <span>Reset</span>
          </button>
        </div>
      </div>

      {/* ── TOP INCOME + SUMMARY METRICS ──────────────────────────── */}
      <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
        {/* Monthly Income */}
        <div className="p-5 rounded-3xl bg-white dark:bg-[#1c1c1e] border border-black/[0.06] dark:border-white/[0.08] shadow-sm flex flex-col justify-between space-y-3">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-mono uppercase tracking-wider text-neutral-400 font-bold">
              Monthly Income
            </span>
            <Wallet className="w-4 h-4 text-purple-500" />
          </div>
          <div className="flex items-center gap-1.5">
            <button
              onClick={() => stepIncome(-1000)}
              className="w-8 h-9 rounded-xl bg-neutral-100 dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 font-bold text-neutral-600 dark:text-neutral-300 hover:bg-neutral-200 dark:hover:bg-neutral-800"
              title="Decrease ₹1,000"
            >
              −
            </button>
            <div className="relative flex-1">
              <span className="absolute left-2.5 top-1/2 -translate-y-1/2 text-xs font-bold text-purple-500">₹</span>
              <input
                type="number"
                value={budget.income}
                onChange={(e) => updateIncome(e.target.value)}
                className="w-full pl-6 pr-2 py-1.5 rounded-xl bg-neutral-50 dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 font-mono font-black text-base text-neutral-900 dark:text-white focus:outline-none focus:border-purple-500"
              />
            </div>
            <button
              onClick={() => stepIncome(1000)}
              className="w-8 h-9 rounded-xl bg-neutral-100 dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 font-bold text-neutral-600 dark:text-neutral-300 hover:bg-neutral-200 dark:hover:bg-neutral-800"
              title="Increase ₹1,000"
            >
              +
            </button>
          </div>
          <span className="text-[11px] text-neutral-400">Net monthly cash inflow</span>
        </div>

        {/* Total Monthly Burn */}
        <div className="p-5 rounded-3xl bg-white dark:bg-[#1c1c1e] border border-black/[0.06] dark:border-white/[0.08] shadow-sm flex flex-col justify-between space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-mono uppercase tracking-wider text-neutral-400 font-bold">
              Total Monthly Burn
            </span>
            <TrendingDown className="w-4 h-4 text-rose-500" />
          </div>
          <div className="text-2xl sm:text-3xl font-black font-mono text-neutral-900 dark:text-white">
            {formatINR(totalBurn)}
          </div>
          <span className="text-[11px] text-neutral-400">
            {totalItemCount} items across active sections
          </span>
        </div>

        {/* Pure Liquid Surplus */}
        <div className="p-5 rounded-3xl bg-white dark:bg-[#1c1c1e] border border-black/[0.06] dark:border-white/[0.08] shadow-sm flex flex-col justify-between space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-mono uppercase tracking-wider text-neutral-400 font-bold">
              Pure Liquid Surplus
            </span>
            <TrendingUp className={`w-4 h-4 ${surplus >= 0 ? 'text-emerald-500' : 'text-rose-500'}`} />
          </div>
          <div className={`text-2xl sm:text-3xl font-black font-mono ${surplus >= 0 ? 'text-emerald-500' : 'text-rose-500'}`}>
            {surplus >= 0 ? '+' : '−'}{formatINR(Math.abs(surplus))}
          </div>
          <span className={`text-[11px] font-medium ${surplus >= 0 ? 'text-neutral-400' : 'text-rose-500'}`}>
            {surplus >= 0
              ? `Savings Rate: ${savingsRate}% of income preserved`
              : `Deficit: Burn exceeds income by ${formatINR(Math.abs(surplus))}`}
          </span>
        </div>

        {/* Total Debt Pending */}
        <div className="p-5 rounded-3xl bg-white dark:bg-[#1c1c1e] border border-black/[0.06] dark:border-white/[0.08] shadow-sm flex flex-col justify-between space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-mono uppercase tracking-wider text-neutral-400 font-bold">
              Total Debt Pending
            </span>
            <CreditCard className="w-4 h-4 text-amber-500" />
          </div>
          <div className="text-2xl sm:text-3xl font-black font-mono text-amber-500">
            {formatINR(totalDebtPending)}
          </div>
          <span className="text-[11px] text-neutral-400">
            Monthly EMIs: <b className="text-neutral-700 dark:text-neutral-200">{formatINR(emiTotal)}</b>
          </span>
        </div>
      </div>

      {/* ── SECTION 1: ACTIVE LOANS & EMIs ────────────────────────── */}
      <div className="p-6 rounded-3xl bg-white dark:bg-[#1c1c1e] border border-black/[0.06] dark:border-white/[0.08] shadow-sm space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-neutral-100 dark:border-neutral-800">
          <div>
            <div className="flex items-center gap-2.5">
              <CreditCard className="w-5 h-5 text-amber-500" />
              <h3 className="text-base font-bold text-neutral-900 dark:text-white">Active Loans & EMIs</h3>
              <span className="text-xs font-mono font-bold px-2.5 py-0.5 rounded-full bg-amber-500/10 text-amber-600 dark:text-amber-400 border border-amber-500/20">
                {formatINR(emiTotal)}/mo
              </span>
            </div>
            <p className="text-xs text-neutral-400 mt-0.5">
              Tracks monthly EMI obligation and how many installments remain
            </p>
          </div>
          <button
            onClick={() => addItem('emis', { name: '', amount: 0, emisLeft: 6 })}
            className="px-3.5 py-2 rounded-xl text-xs font-bold bg-amber-500/10 text-amber-600 dark:text-amber-400 border border-amber-500/20 hover:bg-amber-500/20 transition-colors flex items-center gap-1.5 self-start sm:self-auto"
          >
            <Plus className="w-3.5 h-3.5" /> Add EMI / Loan
          </button>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse min-w-[600px]">
            <thead>
              <tr className="text-[11px] font-mono uppercase text-neutral-400 border-b border-neutral-100 dark:border-neutral-800">
                <th className="py-2 pr-3 w-[38%]">Loan / EMI Name</th>
                <th className="py-2 px-3 w-[26%]">Monthly EMI (₹)</th>
                <th className="py-2 px-3 w-[18%]">EMIs Left</th>
                <th className="py-2 px-3 w-[14%]">Total Pending</th>
                <th className="py-2 pl-2 w-[4%]"></th>
              </tr>
            </thead>
            <tbody className="divide-y divide-neutral-100 dark:divide-neutral-800/60">
              {budget.emis.length === 0 ? (
                <tr>
                  <td colSpan={5} className="py-6 text-center text-xs text-neutral-400">
                    No active EMIs. Click "+ Add EMI / Loan" to add one.
                  </td>
                </tr>
              ) : (
                budget.emis.map((e) => {
                  const pend = (Number(e.amount) || 0) * (Number(e.emisLeft) || 0);
                  return (
                    <tr key={e.id} className="text-sm">
                      <td className="py-3 pr-3">
                        <input
                          type="text"
                          placeholder="e.g. Fibe EMI / Car Loan"
                          value={e.name}
                          onChange={(ev) => updateItem('emis', e.id, 'name', ev.target.value)}
                          className="w-full px-3 py-1.5 rounded-xl bg-neutral-50 dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 text-xs font-semibold text-neutral-900 dark:text-white focus:outline-none focus:border-amber-500"
                        />
                      </td>
                      <td className="py-3 px-3">
                        <div className="flex items-center gap-1">
                          <button
                            onClick={() => stepItem('emis', e.id, 'amount', -500)}
                            className="w-7 h-8 rounded-lg bg-neutral-100 dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 text-xs font-bold"
                          >
                            −
                          </button>
                          <input
                            type="number"
                            value={e.amount}
                            onChange={(ev) => updateItem('emis', e.id, 'amount', ev.target.value)}
                            className="w-full px-2 py-1.5 rounded-lg bg-neutral-50 dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 font-mono text-xs font-bold text-center text-neutral-900 dark:text-white"
                          />
                          <button
                            onClick={() => stepItem('emis', e.id, 'amount', 500)}
                            className="w-7 h-8 rounded-lg bg-neutral-100 dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 text-xs font-bold"
                          >
                            +
                          </button>
                        </div>
                      </td>
                      <td className="py-3 px-3">
                        <div className="flex items-center gap-1">
                          <button
                            onClick={() => stepItem('emis', e.id, 'emisLeft', -1)}
                            className="w-7 h-8 rounded-lg bg-neutral-100 dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 text-xs font-bold"
                          >
                            −
                          </button>
                          <input
                            type="number"
                            value={e.emisLeft}
                            onChange={(ev) => updateItem('emis', e.id, 'emisLeft', ev.target.value)}
                            className="w-full px-2 py-1.5 rounded-lg bg-neutral-50 dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 font-mono text-xs font-bold text-center text-neutral-900 dark:text-white"
                          />
                          <button
                            onClick={() => stepItem('emis', e.id, 'emisLeft', 1)}
                            className="w-7 h-8 rounded-lg bg-neutral-100 dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 text-xs font-bold"
                          >
                            +
                          </button>
                        </div>
                      </td>
                      <td className="py-3 px-3 font-mono text-xs font-bold text-amber-500">
                        {formatINR(pend)}
                      </td>
                      <td className="py-3 pl-2 text-right">
                        <button
                          onClick={() => removeItem('emis', e.id)}
                          className="p-1.5 rounded-lg text-neutral-400 hover:text-rose-500 hover:bg-rose-500/10 transition-colors"
                          title="Delete"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        <div className="pt-2 border-t border-neutral-100 dark:border-neutral-800 text-xs text-neutral-500 dark:text-neutral-400 flex flex-wrap gap-3 justify-between">
          <span>
            Total Monthly EMIs: <strong className="text-neutral-900 dark:text-white font-mono">{formatINR(emiTotal)}</strong>
          </span>
          <span>
            Total Debt Pending: <strong className="text-amber-500 font-mono">{formatINR(emiPending)}</strong>
          </span>
        </div>
      </div>

      {/* ── SECTION 2: HOUSE RENT & FIXED LIVING ──────────────────── */}
      <div className="p-6 rounded-3xl bg-white dark:bg-[#1c1c1e] border border-black/[0.06] dark:border-white/[0.08] shadow-sm space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-neutral-100 dark:border-neutral-800">
          <div>
            <div className="flex items-center gap-2.5">
              <Home className="w-5 h-5 text-sky-500" />
              <h3 className="text-base font-bold text-neutral-900 dark:text-white">House Rent & Fixed Living</h3>
              <span className="text-xs font-mono font-bold px-2.5 py-0.5 rounded-full bg-sky-500/10 text-sky-600 dark:text-sky-400 border border-sky-500/20">
                {formatINR(rentTotal)}/mo
              </span>
            </div>
            <p className="text-xs text-neutral-400 mt-0.5">
              Fixed recurring living costs (House rent, maintenance, utilities)
            </p>
          </div>
          <button
            onClick={() => addItem('rent', { name: '', amount: 0 })}
            className="px-3.5 py-2 rounded-xl text-xs font-bold bg-sky-500/10 text-sky-600 dark:text-sky-400 border border-sky-500/20 hover:bg-sky-500/20 transition-colors flex items-center gap-1.5 self-start sm:self-auto"
          >
            <Plus className="w-3.5 h-3.5" /> Add Living Expense
          </button>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse min-w-[480px]">
            <thead>
              <tr className="text-[11px] font-mono uppercase text-neutral-400 border-b border-neutral-100 dark:border-neutral-800">
                <th className="py-2 pr-3 w-[60%]">Expense Name</th>
                <th className="py-2 px-3 w-[35%]">Monthly Amount (₹)</th>
                <th className="py-2 pl-2 w-[5%]"></th>
              </tr>
            </thead>
            <tbody className="divide-y divide-neutral-100 dark:divide-neutral-800/60">
              {budget.rent.map((r) => (
                <tr key={r.id}>
                  <td className="py-3 pr-3">
                    <input
                      type="text"
                      placeholder="e.g. House Rent"
                      value={r.name}
                      onChange={(ev) => updateItem('rent', r.id, 'name', ev.target.value)}
                      className="w-full px-3 py-1.5 rounded-xl bg-neutral-50 dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 text-xs font-semibold text-neutral-900 dark:text-white focus:outline-none focus:border-sky-500"
                    />
                  </td>
                  <td className="py-3 px-3">
                    <div className="flex items-center gap-1 max-w-[240px]">
                      <button
                        onClick={() => stepItem('rent', r.id, 'amount', -500)}
                        className="w-7 h-8 rounded-lg bg-neutral-100 dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 text-xs font-bold"
                      >
                        −
                      </button>
                      <input
                        type="number"
                        value={r.amount}
                        onChange={(ev) => updateItem('rent', r.id, 'amount', ev.target.value)}
                        className="w-full px-2 py-1.5 rounded-lg bg-neutral-50 dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 font-mono text-xs font-bold text-center text-neutral-900 dark:text-white"
                      />
                      <button
                        onClick={() => stepItem('rent', r.id, 'amount', 500)}
                        className="w-7 h-8 rounded-lg bg-neutral-100 dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 text-xs font-bold"
                      >
                        +
                      </button>
                    </div>
                  </td>
                  <td className="py-3 pl-2 text-right">
                    <button
                      onClick={() => removeItem('rent', r.id)}
                      className="p-1.5 rounded-lg text-neutral-400 hover:text-rose-500 hover:bg-rose-500/10 transition-colors"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* ── SECTION 3: SUPPLEMENTS & NUTRITION COST ENGINE ────────── */}
      <div className="p-6 rounded-3xl bg-white dark:bg-[#1c1c1e] border border-black/[0.06] dark:border-white/[0.08] shadow-sm space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-neutral-100 dark:border-neutral-800">
          <div>
            <div className="flex items-center gap-2.5">
              <Sparkles className="w-5 h-5 text-emerald-500" />
              <h3 className="text-base font-bold text-neutral-900 dark:text-white">Supplements & Nutrition Budget</h3>
              <span className="text-xs font-mono font-bold px-2.5 py-0.5 rounded-full bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border border-emerald-500/20">
                {formatINR(suppTotal)}
              </span>
            </div>
            <p className="text-xs text-neutral-400 mt-0.5">
              Calculates Cost Per Serving and Daily Cost based on your daily intake
            </p>
          </div>
          <button
            onClick={() => addItem('supplements', { name: '', price: 0, servings: 30, perDay: 1 })}
            className="px-3.5 py-2 rounded-xl text-xs font-bold bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border border-emerald-500/20 hover:bg-emerald-500/20 transition-colors flex items-center gap-1.5 self-start sm:self-auto"
          >
            <Plus className="w-3.5 h-3.5" /> Add Supplement / Food
          </button>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse min-w-[700px]">
            <thead>
              <tr className="text-[11px] font-mono uppercase text-neutral-400 border-b border-neutral-100 dark:border-neutral-800">
                <th className="py-2 pr-3 w-[30%]">Brand / Item</th>
                <th className="py-2 px-2 w-[20%]">Total Price (₹)</th>
                <th className="py-2 px-2 w-[15%]">Total Servings</th>
                <th className="py-2 px-2 w-[13%]">Servings / Day</th>
                <th className="py-2 px-2 w-[9%]">Cost / Srv</th>
                <th className="py-2 px-2 w-[9%]">Cost / Day</th>
                <th className="py-2 pl-2 w-[4%]"></th>
              </tr>
            </thead>
            <tbody className="divide-y divide-neutral-100 dark:divide-neutral-800/60">
              {budget.supplements.map((s) => {
                const servings = Number(s.servings) || 0;
                const price = Number(s.price) || 0;
                const perDay = Number(s.perDay) || 1;
                const cps = servings > 0 ? (price / servings).toFixed(2) : '0';
                const cpd = servings > 0 ? ((price / servings) * perDay).toFixed(2) : '0';
                const days = servings > 0 && perDay > 0 ? Math.floor(servings / perDay) : 0;

                return (
                  <tr key={s.id}>
                    <td className="py-3 pr-3">
                      <input
                        type="text"
                        placeholder="e.g. Impact Whey"
                        value={s.name}
                        onChange={(ev) => updateItem('supplements', s.id, 'name', ev.target.value)}
                        className="w-full px-3 py-1.5 rounded-xl bg-neutral-50 dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 text-xs font-semibold text-neutral-900 dark:text-white focus:outline-none focus:border-emerald-500"
                      />
                    </td>
                    <td className="py-3 px-2">
                      <div className="flex items-center gap-1">
                        <button
                          onClick={() => stepItem('supplements', s.id, 'price', -100)}
                          className="w-6 h-8 rounded-lg bg-neutral-100 dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 text-xs font-bold"
                        >
                          −
                        </button>
                        <input
                          type="number"
                          value={s.price}
                          onChange={(ev) => updateItem('supplements', s.id, 'price', ev.target.value)}
                          className="w-full px-1.5 py-1.5 rounded-lg bg-neutral-50 dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 font-mono text-xs font-bold text-center text-neutral-900 dark:text-white"
                        />
                        <button
                          onClick={() => stepItem('supplements', s.id, 'price', 100)}
                          className="w-6 h-8 rounded-lg bg-neutral-100 dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 text-xs font-bold"
                        >
                          +
                        </button>
                      </div>
                    </td>
                    <td className="py-3 px-2">
                      <div className="flex items-center gap-1">
                        <button
                          onClick={() => stepItem('supplements', s.id, 'servings', -1)}
                          className="w-6 h-8 rounded-lg bg-neutral-100 dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 text-xs font-bold"
                        >
                          −
                        </button>
                        <input
                          type="number"
                          value={s.servings}
                          onChange={(ev) => updateItem('supplements', s.id, 'servings', ev.target.value)}
                          className="w-full px-1.5 py-1.5 rounded-lg bg-neutral-50 dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 font-mono text-xs font-bold text-center text-neutral-900 dark:text-white"
                        />
                        <button
                          onClick={() => stepItem('supplements', s.id, 'servings', 1)}
                          className="w-6 h-8 rounded-lg bg-neutral-100 dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 text-xs font-bold"
                        >
                          +
                        </button>
                      </div>
                    </td>
                    <td className="py-3 px-2">
                      <div className="flex items-center gap-1">
                        <button
                          onClick={() => stepItem('supplements', s.id, 'perDay', -1)}
                          className="w-6 h-8 rounded-lg bg-neutral-100 dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 text-xs font-bold"
                        >
                          −
                        </button>
                        <input
                          type="number"
                          value={s.perDay}
                          onChange={(ev) => updateItem('supplements', s.id, 'perDay', ev.target.value)}
                          className="w-full px-1.5 py-1.5 rounded-lg bg-neutral-50 dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 font-mono text-xs font-bold text-center text-neutral-900 dark:text-white"
                        />
                        <button
                          onClick={() => stepItem('supplements', s.id, 'perDay', 1)}
                          className="w-6 h-8 rounded-lg bg-neutral-100 dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 text-xs font-bold"
                        >
                          +
                        </button>
                      </div>
                    </td>
                    <td className="py-3 px-2 font-mono text-xs font-bold text-neutral-700 dark:text-neutral-300">
                      ₹{cps}
                    </td>
                    <td className="py-3 px-2 font-mono text-xs">
                      <span className="font-bold text-emerald-500 block">₹{cpd}</span>
                      {days > 0 && <span className="text-[10px] text-neutral-400">({days}d)</span>}
                    </td>
                    <td className="py-3 pl-2 text-right">
                      <button
                        onClick={() => removeItem('supplements', s.id)}
                        className="p-1.5 rounded-lg text-neutral-400 hover:text-rose-500 hover:bg-rose-500/10 transition-colors"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      {/* ── SECTION 4: EXTRA EXPENSES (FOOD, RUNNING, GEAR & MISC) ── */}
      <div className="p-6 rounded-3xl bg-white dark:bg-[#1c1c1e] border border-black/[0.06] dark:border-white/[0.08] shadow-sm space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-neutral-100 dark:border-neutral-800">
          <div>
            <div className="flex items-center gap-2.5">
              <ShoppingBag className="w-5 h-5 text-purple-500" />
              <h3 className="text-base font-bold text-neutral-900 dark:text-white">
                Extra Expenses (Food, Running, Gear & Discretionary)
              </h3>
              <span className="text-xs font-mono font-bold px-2.5 py-0.5 rounded-full bg-purple-500/10 text-purple-600 dark:text-purple-400 border border-purple-500/20">
                {formatINR(extraTotal)}/mo
              </span>
            </div>
            <p className="text-xs text-neutral-400 mt-0.5">
              Groceries, food expenses, race registrations, running shoes, travel, or one-off items
            </p>
          </div>
          <button
            onClick={() => addItem('extras', { name: '', amount: 0 })}
            className="px-3.5 py-2 rounded-xl text-xs font-bold bg-purple-500/10 text-purple-600 dark:text-purple-400 border border-purple-500/20 hover:bg-purple-500/20 transition-colors flex items-center gap-1.5 self-start sm:self-auto"
          >
            <Plus className="w-3.5 h-3.5" /> Add Extra
          </button>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse min-w-[480px]">
            <thead>
              <tr className="text-[11px] font-mono uppercase text-neutral-400 border-b border-neutral-100 dark:border-neutral-800">
                <th className="py-2 pr-3 w-[60%]">Expense Name</th>
                <th className="py-2 px-3 w-[35%]">Monthly Amount (₹)</th>
                <th className="py-2 pl-2 w-[5%]"></th>
              </tr>
            </thead>
            <tbody className="divide-y divide-neutral-100 dark:divide-neutral-800/60">
              {budget.extras.map((ex) => (
                <tr key={ex.id}>
                  <td className="py-3 pr-3">
                    <input
                      type="text"
                      placeholder="e.g. Monthly Food / Groceries"
                      value={ex.name}
                      onChange={(ev) => updateItem('extras', ex.id, 'name', ev.target.value)}
                      className="w-full px-3 py-1.5 rounded-xl bg-neutral-50 dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 text-xs font-semibold text-neutral-900 dark:text-white focus:outline-none focus:border-purple-500"
                    />
                  </td>
                  <td className="py-3 px-3">
                    <div className="flex items-center gap-1 max-w-[240px]">
                      <button
                        onClick={() => stepItem('extras', ex.id, 'amount', -100)}
                        className="w-7 h-8 rounded-lg bg-neutral-100 dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 text-xs font-bold"
                      >
                        −
                      </button>
                      <input
                        type="number"
                        value={ex.amount}
                        onChange={(ev) => updateItem('extras', ex.id, 'amount', ev.target.value)}
                        className="w-full px-2 py-1.5 rounded-lg bg-neutral-50 dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 font-mono text-xs font-bold text-center text-neutral-900 dark:text-white"
                      />
                      <button
                        onClick={() => stepItem('extras', ex.id, 'amount', 100)}
                        className="w-7 h-8 rounded-lg bg-neutral-100 dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 text-xs font-bold"
                      >
                        +
                      </button>
                    </div>
                  </td>
                  <td className="py-3 pl-2 text-right">
                    <button
                      onClick={() => removeItem('extras', ex.id)}
                      className="p-1.5 rounded-lg text-neutral-400 hover:text-rose-500 hover:bg-rose-500/10 transition-colors"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* ── CUSTOM USER-ADDED SECTIONS ────────────────────────────── */}
      {budget.customSections.map((sec) => {
        const secTotal = (sec.items || []).reduce(
          (sum, it) => sum + (sec.type === 'nutrition' ? Number(it.price) || 0 : Number(it.amount) || 0),
          0
        );
        return (
          <div
            key={sec.id}
            className="p-6 rounded-3xl bg-white dark:bg-[#1c1c1e] border border-black/[0.06] dark:border-white/[0.08] shadow-sm space-y-4"
          >
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-neutral-100 dark:border-neutral-800">
              <div>
                <div className="flex items-center gap-2.5">
                  <h3 className="text-base font-bold text-neutral-900 dark:text-white">{sec.title}</h3>
                  <span className="text-xs font-mono font-bold px-2.5 py-0.5 rounded-full bg-purple-500/10 text-purple-500 border border-purple-500/20">
                    {formatINR(secTotal)}
                  </span>
                </div>
                <p className="text-xs text-neutral-400 mt-0.5 capitalize">Custom {sec.type} section</p>
              </div>
              <div className="flex items-center gap-2">
                <button
                  onClick={() => addCustomItem(sec.id)}
                  className="px-3 py-1.5 rounded-xl text-xs font-bold bg-purple-500/10 text-purple-500 border border-purple-500/20 hover:bg-purple-500/20"
                >
                  + Add Item
                </button>
                <button
                  onClick={() => removeCustomSection(sec.id)}
                  className="px-3 py-1.5 rounded-xl text-xs font-bold bg-rose-500/10 text-rose-500 border border-rose-500/20 hover:bg-rose-500/20"
                >
                  Delete Section
                </button>
              </div>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse min-w-[480px]">
                <tbody className="divide-y divide-neutral-100 dark:divide-neutral-800/60">
                  {(sec.items || []).map((it) => (
                    <tr key={it.id}>
                      <td className="py-2.5 pr-3 w-[50%]">
                        <input
                          type="text"
                          placeholder="Item name"
                          value={it.name}
                          onChange={(ev) => updateCustomItem(sec.id, it.id, 'name', ev.target.value)}
                          className="w-full px-3 py-1.5 rounded-xl bg-neutral-50 dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 text-xs font-semibold text-neutral-900 dark:text-white"
                        />
                      </td>
                      {sec.type === 'emi' ? (
                        <>
                          <td className="py-2.5 px-2">
                            <input
                              type="number"
                              value={it.amount}
                              onChange={(ev) => updateCustomItem(sec.id, it.id, 'amount', ev.target.value)}
                              className="w-full px-2 py-1.5 rounded-lg bg-neutral-50 dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 font-mono text-xs font-bold text-center"
                            />
                          </td>
                          <td className="py-2.5 px-2">
                            <input
                              type="number"
                              value={it.emisLeft}
                              onChange={(ev) => updateCustomItem(sec.id, it.id, 'emisLeft', ev.target.value)}
                              className="w-20 px-2 py-1.5 rounded-lg bg-neutral-50 dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 font-mono text-xs font-bold text-center"
                            />
                          </td>
                          <td className="py-2.5 px-2 font-mono text-xs font-bold text-amber-500">
                            {formatINR((Number(it.amount) || 0) * (Number(it.emisLeft) || 0))}
                          </td>
                        </>
                      ) : sec.type === 'nutrition' ? (
                        <>
                          <td className="py-2.5 px-2">
                            <input
                              type="number"
                              value={it.price}
                              onChange={(ev) => updateCustomItem(sec.id, it.id, 'price', ev.target.value)}
                              className="w-24 px-2 py-1.5 rounded-lg bg-neutral-50 dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 font-mono text-xs font-bold text-center"
                            />
                          </td>
                          <td className="py-2.5 px-2 font-mono text-xs text-emerald-500 font-bold">
                            ₹{Number(it.servings) > 0 ? ((Number(it.price) / Number(it.servings)) * (Number(it.perDay) || 1)).toFixed(2) : '0'}/day
                          </td>
                        </>
                      ) : (
                        <td className="py-2.5 px-2">
                          <div className="flex items-center gap-1 max-w-[220px]">
                            <button
                              onClick={() => stepCustomItem(sec.id, it.id, 'amount', -100)}
                              className="w-7 h-8 rounded-lg bg-neutral-100 dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 text-xs font-bold"
                            >
                              −
                            </button>
                            <input
                              type="number"
                              value={it.amount}
                              onChange={(ev) => updateCustomItem(sec.id, it.id, 'amount', ev.target.value)}
                              className="w-full px-2 py-1.5 rounded-lg bg-neutral-50 dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 font-mono text-xs font-bold text-center"
                            />
                            <button
                              onClick={() => stepCustomItem(sec.id, it.id, 'amount', 100)}
                              className="w-7 h-8 rounded-lg bg-neutral-100 dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 text-xs font-bold"
                            >
                              +
                            </button>
                          </div>
                        </td>
                      )}
                      <td className="py-2.5 pl-2 text-right">
                        <button
                          onClick={() => removeCustomItem(sec.id, it.id)}
                          className="p-1.5 rounded-lg text-neutral-400 hover:text-rose-500"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        );
      })}

      {/* ── DAILY SUPPLEMENT ADHERENCE CHECKLIST ──────────────────── */}
      <div className="p-6 rounded-3xl bg-white dark:bg-[#1c1c1e] border border-black/[0.06] dark:border-white/[0.08] shadow-sm space-y-4">
        <div className="flex justify-between items-center pb-2 border-b border-neutral-100 dark:border-neutral-800">
          <h3 className="text-base font-bold text-neutral-900 dark:text-white">
            Daily Supplement Stack Checklist
          </h3>
          <span className="text-xs font-mono font-bold px-2.5 py-1 rounded-xl bg-purple-500/10 text-purple-500">
            {takenCount} / {supplementsChecklist.length} Completed
          </span>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          {supplementsChecklist.map((item) => (
            <div
              key={item.id}
              onClick={() =>
                setSupplementsChecklist((prev) =>
                  prev.map((s) => (s.id === item.id ? { ...s, status: !s.status } : s))
                )
              }
              className={`p-3.5 rounded-2xl cursor-pointer transition-all border flex items-center justify-between gap-3 ${
                item.status
                  ? 'bg-purple-500/5 border-purple-500/30 dark:bg-purple-500/10'
                  : 'bg-neutral-50 dark:bg-neutral-900 border-neutral-200/50 dark:border-neutral-800 opacity-60'
              }`}
            >
              <div className="flex items-center gap-3">
                <div
                  className={`w-5 h-5 rounded-md flex items-center justify-center ${
                    item.status ? 'bg-purple-500 text-white' : 'border border-neutral-400 dark:border-neutral-600'
                  }`}
                >
                  {item.status && <CheckCircle2 className="w-3.5 h-3.5" />}
                </div>
                <div>
                  <h4 className={`text-xs font-bold ${item.status ? 'text-neutral-900 dark:text-white' : 'text-neutral-500 line-through'}`}>
                    {item.name}
                  </h4>
                  <span className="text-[10px] text-neutral-400 font-mono">
                    {item.dosage} • {item.timing}
                  </span>
                </div>
              </div>
              <span className={`text-[10px] font-mono font-bold ${item.status ? 'text-purple-500' : 'text-neutral-400'}`}>
                {item.status ? 'Taken' : 'Pending'}
              </span>
            </div>
          ))}
        </div>
      </div>

      {/* ── MODAL: ADD CUSTOM SECTION ─────────────────────────────── */}
      <AnimatePresence>
        {showSectionModal && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4"
          >
            <div className="w-full max-w-md p-6 rounded-3xl bg-white dark:bg-[#1c1c1e] border border-neutral-200 dark:border-neutral-800 shadow-xl space-y-4">
              <div className="flex items-center justify-between">
                <h3 className="text-base font-bold text-neutral-900 dark:text-white">Add New Custom Section</h3>
                <button onClick={() => setShowSectionModal(false)} className="text-neutral-400 hover:text-neutral-700">
                  <X className="w-4 h-4" />
                </button>
              </div>
              <div className="space-y-3">
                <div>
                  <label className="text-[11px] font-mono uppercase text-neutral-400 font-bold block mb-1">
                    Section Title
                  </label>
                  <input
                    type="text"
                    placeholder="e.g. Food & Groceries, Subscriptions, Investments"
                    value={newSecTitle}
                    onChange={(e) => setNewSecTitle(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl bg-neutral-50 dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 text-xs font-semibold text-neutral-900 dark:text-white"
                  />
                </div>
                <div>
                  <label className="text-[11px] font-mono uppercase text-neutral-400 font-bold block mb-1">
                    Section Type
                  </label>
                  <select
                    value={newSecType}
                    onChange={(e) => setNewSecType(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl bg-neutral-50 dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 text-xs font-semibold text-neutral-900 dark:text-white"
                  >
                    <option value="standard">Standard Expenses (Item Name + Monthly Amount)</option>
                    <option value="emi">EMI / Installments (Loan + Monthly EMI + EMIs Left)</option>
                    <option value="nutrition">Nutrition & Servings (Item + Price + Servings + Daily Intake)</option>
                  </select>
                </div>
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  onClick={() => setShowSectionModal(false)}
                  className="px-4 py-2 rounded-xl text-xs font-bold border border-neutral-200 dark:border-neutral-800 text-neutral-600 dark:text-neutral-400"
                >
                  Cancel
                </button>
                <button
                  onClick={createCustomSection}
                  className="px-4 py-2 rounded-xl text-xs font-bold bg-purple-500 text-white hover:bg-purple-600"
                >
                  Create Section
                </button>
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* ── MODAL: IMPORT JSON ────────────────────────────────────── */}
      <AnimatePresence>
        {showImportModal && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4"
          >
            <div className="w-full max-w-md p-6 rounded-3xl bg-white dark:bg-[#1c1c1e] border border-neutral-200 dark:border-neutral-800 shadow-xl space-y-4">
              <div className="flex items-center justify-between">
                <h3 className="text-base font-bold text-neutral-900 dark:text-white">Import Budget JSON</h3>
                <button onClick={() => setShowImportModal(false)} className="text-neutral-400 hover:text-neutral-700">
                  <X className="w-4 h-4" />
                </button>
              </div>
              <textarea
                value={importText}
                onChange={(e) => setImportText(e.target.value)}
                placeholder="Paste exported JSON here..."
                className="w-full h-36 p-3 rounded-xl bg-neutral-50 dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 font-mono text-xs text-neutral-900 dark:text-white"
              />
              <div className="flex justify-end gap-2">
                <button
                  onClick={() => setShowImportModal(false)}
                  className="px-4 py-2 rounded-xl text-xs font-bold border border-neutral-200 dark:border-neutral-800 text-neutral-600 dark:text-neutral-400"
                >
                  Cancel
                </button>
                <button
                  onClick={handleImportJson}
                  className="px-4 py-2 rounded-xl text-xs font-bold bg-purple-500 text-white hover:bg-purple-600"
                >
                  Restore Data
                </button>
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </motion.div>
  );
}
