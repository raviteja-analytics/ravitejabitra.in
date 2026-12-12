import React, { useState, useEffect } from 'react';
import { motion } from 'framer-motion';
import { RefreshCw, Footprints, Gauge, Calendar, CheckCircle2, AlertTriangle } from 'lucide-react';

const ADIDAS_VIEWS = [
  { id: 'side', label: 'Side View', src: '/shoes/adidas-supernova-rise-3.png' },
  { id: 'front', label: 'Front View', src: '/shoes/adidas-supernova-rise-3-angle.png' },
  { id: 'rear', label: 'Rear View', src: '/shoes/adidas-supernova-rise-3-rear.png' }
];

function getShoeMeta(name = '') {
  const n = name.toLowerCase();
  if (n.includes('ekiden') || n.includes('deviate')) {
    return {
      type: 'video',
      videoSrc: '/shoes/Puma%20Deviate%20Nitro%203%20Ekiden.mp4',
      desc: 'Plated speed trainer featuring double-layer NITRO Elite foam and a carbon-composite PWRPLATE. Engineered for tempo runs and race-day performance.'
    };
  }
  if (n.includes('asics') || n.includes('gt-2000')) {
    return {
      type: 'video',
      videoSrc: '/shoes/Asics%20GT%202000-13.mp4',
      desc: 'Reliable daily stability trainer featuring PureGEL technology and FF BLAST PLUS cushioning for soft landings and smooth transitions.'
    };
  }
  if (n.includes('adidas') || n.includes('supernova') || n.includes('rise')) {
    return {
      type: 'video',
      videoSrc: '/shoes/adidas_supernova_rise3.mp4',
      desc: 'Daily comfort trainer engineered with responsive Dreamstrike+ super-foam and dense foam Support Rods for effortless transitions and everyday mileage.'
    };
  }
  return {
    type: 'icon',
    desc: 'Active running shoe in training rotation.'
  };
}

export default function ShoesPage() {
  const [shoes, setShoes] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [source, setSource] = useState('GoogleSheets');
  const [adidasView, setAdidasView] = useState(ADIDAS_VIEWS[0].src);

  const fetchShoes = async () => {
    setLoading(true);
    setError('');
    try {
      const res = await fetch('/api/shoes', { cache: 'no-store' });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Failed to load shoe rotation');
      setShoes(Array.isArray(json.shoes) ? json.shoes : []);
      if (json.source) setSource(json.source);
    } catch (err) {
      setError(err.message || 'Could not fetch shoe mileage.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchShoes();
  }, []);

  const totalKm = Math.round(shoes.reduce((s, sh) => s + (Number(sh.total_distance_km) || 0), 0) * 10) / 10;
  const totalGoalKm = shoes.reduce((s, sh) => s + (Number(sh.goal_km) || 700), 0);
  const totalRemainingKm = Math.max(0, Math.round((totalGoalKm - totalKm) * 10) / 10);

  return (
    <motion.div
      initial={{ opacity: 0, y: 12 }}
      animate={{ opacity: 1, y: 0 }}
      className="space-y-8"
    >
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <div className="inline-flex items-center gap-2 text-[11px] font-mono font-bold uppercase tracking-widest text-rose-500 bg-rose-500/10 px-3 py-1 rounded-full border border-rose-500/20 mb-2">
            <Footprints className="w-3.5 h-3.5" />
            <span>Live Google Sheets Rotation ({source})</span>
          </div>
          <h1 className="text-3xl sm:text-4xl font-black tracking-tight text-neutral-900 dark:text-white">
            Shoe Rotation &amp; Mileage
          </h1>
          <p className="text-xs sm:text-sm text-neutral-500 dark:text-neutral-400 mt-1">
            Tracking cumulative distance, remaining midsole lifespan, and active rotation across training pairs.
          </p>
        </div>

        <button
          type="button"
          onClick={fetchShoes}
          disabled={loading}
          className="px-4 py-2.5 rounded-2xl bg-white dark:bg-neutral-900 border border-black/10 dark:border-white/10 hover:border-rose-500/40 text-xs font-bold uppercase tracking-wider text-neutral-800 dark:text-neutral-200 flex items-center gap-2 self-start sm:self-auto transition-all"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin text-rose-500' : ''}`} />
          <span>{loading ? 'Syncing Sheet...' : 'Sync Sheet'}</span>
        </button>
      </div>

      {/* Summary KPIs */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <div className="p-5 rounded-3xl bg-white/80 dark:bg-neutral-900/60 border border-black/[0.06] dark:border-white/[0.08] backdrop-blur-xl">
          <div className="text-[11px] font-mono uppercase text-neutral-500">Active Rotation</div>
          <div className="text-2xl font-black font-mono text-neutral-900 dark:text-white mt-1">
            {shoes.length} Pairs
          </div>
        </div>
        <div className="p-5 rounded-3xl bg-white/80 dark:bg-neutral-900/60 border border-black/[0.06] dark:border-white/[0.08] backdrop-blur-xl">
          <div className="text-[11px] font-mono uppercase text-neutral-500">Total Rotation Distance</div>
          <div className="text-2xl font-black font-mono text-rose-500 mt-1">
            {totalKm.toFixed(1)} km
          </div>
        </div>
        <div className="p-5 rounded-3xl bg-white/80 dark:bg-neutral-900/60 border border-black/[0.06] dark:border-white/[0.08] backdrop-blur-xl">
          <div className="text-[11px] font-mono uppercase text-neutral-500">Remaining Lifespan</div>
          <div className="text-2xl font-black font-mono text-emerald-500 mt-1">
            {totalRemainingKm.toFixed(1)} km
          </div>
        </div>
      </div>

      {error && (
        <div className="p-4 rounded-2xl bg-rose-500/10 border border-rose-500/30 text-xs font-semibold text-rose-500">
          {error}
        </div>
      )}

      {/* Shoe Cards with Original Motion Videos & Multi-Angle Gallery */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
        {shoes.map((shoe) => {
          const dist = Math.round((Number(shoe.total_distance_km) || 0) * 10) / 10;
          const goal = Number(shoe.goal_km) || 700;
          const pct = Math.min(100, Math.round((dist / goal) * 100));
          const remaining = Math.max(0, Math.round((goal - dist) * 10) / 10);
          const nearRetire = pct >= 80;
          const meta = getShoeMeta(shoe.name);

          return (
            <div
              key={shoe.name}
              className="rounded-3xl bg-white/85 dark:bg-neutral-900/70 border border-black/[0.06] dark:border-white/[0.08] backdrop-blur-xl shadow-lg overflow-hidden flex flex-col justify-between"
            >
              {/* Visual Media Showcase */}
              {meta.type === 'video' && (
                <div className="relative w-full aspect-[4/5] bg-black overflow-hidden">
                  <video
                    src={meta.videoSrc}
                    autoPlay
                    loop
                    muted
                    playsInline
                    className="w-full h-full object-cover"
                  />
                  <div className="absolute inset-0 bg-gradient-to-t from-black/70 via-transparent to-transparent pointer-events-none" />
                  <span className={`absolute top-3 right-3 px-2.5 py-1 rounded-full text-[10px] font-mono font-bold uppercase flex items-center gap-1 backdrop-blur-md ${
                    nearRetire
                      ? 'bg-amber-500/20 text-amber-300 border border-amber-500/40'
                      : 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40'
                  }`}>
                    {nearRetire ? <AlertTriangle className="w-3 h-3" /> : <CheckCircle2 className="w-3 h-3" />}
                    <span>{nearRetire ? 'Retire Soon' : 'Healthy'}</span>
                  </span>
                </div>
              )}

              {meta.type === 'adidas_gallery' && (
                <div className="relative w-full aspect-[4/5] bg-gradient-to-b from-slate-900 to-black p-4 flex flex-col items-center justify-between">
                  <span className={`self-end px-2.5 py-1 rounded-full text-[10px] font-mono font-bold uppercase flex items-center gap-1 ${
                    nearRetire
                      ? 'bg-amber-500/20 text-amber-300 border border-amber-500/40'
                      : 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40'
                  }`}>
                    {nearRetire ? <AlertTriangle className="w-3 h-3" /> : <CheckCircle2 className="w-3 h-3" />}
                    <span>{nearRetire ? 'Retire Soon' : 'Healthy'}</span>
                  </span>

                  <img
                    src={adidasView}
                    alt={shoe.name}
                    className="w-full max-h-56 object-contain drop-shadow-[0_14px_22px_rgba(0,0,0,0.65)] transition-all duration-300"
                  />

                  <div className="flex items-center gap-2">
                    {ADIDAS_VIEWS.map((v) => (
                      <button
                        key={v.id}
                        type="button"
                        onClick={() => setAdidasView(v.src)}
                        title={v.label}
                        className={`w-10 h-10 rounded-lg border p-1 bg-slate-900/90 transition-all ${
                          adidasView === v.src
                            ? 'border-rose-500 ring-1 ring-rose-500/50'
                            : 'border-white/15 hover:border-white/40'
                        }`}
                      >
                        <img src={v.src} alt={v.label} className="w-full h-full object-contain" />
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {/* Card Body */}
              <div className="p-6 space-y-4 flex-1 flex flex-col justify-between">
                <div className="space-y-2.5">
                  <div>
                    <h2 className="text-lg font-black tracking-tight text-neutral-900 dark:text-white leading-snug">
                      {shoe.name}
                    </h2>
                    <div className="flex items-center gap-1.5 text-[11px] font-mono text-neutral-500 mt-1">
                      <Calendar className="w-3 h-3" />
                      <span>{shoe.latest_date || 'Active'}</span>
                    </div>
                  </div>

                  <p className="text-xs text-neutral-600 dark:text-neutral-400 leading-relaxed">
                    {meta.desc}
                  </p>

                  <div className="pt-1">
                    <div className="flex items-baseline justify-between font-mono mb-2">
                      <span className="text-2xl font-black text-neutral-900 dark:text-white">
                        {dist.toFixed(1)} <span className="text-xs font-normal text-neutral-500">km</span>
                      </span>
                      <span className="text-xs text-neutral-500">
                        {pct}% of {goal} km
                      </span>
                    </div>
                    <div className="w-full h-2.5 rounded-full bg-neutral-200 dark:bg-neutral-800 overflow-hidden">
                      <div
                        className={`h-full rounded-full transition-all duration-700 ${
                          nearRetire ? 'bg-amber-500' : 'bg-gradient-to-r from-rose-500 to-amber-500'
                        }`}
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                  </div>
                </div>

                <div className="pt-3 border-t border-black/[0.06] dark:border-white/[0.06] flex items-center justify-between text-[11px] font-mono text-neutral-500">
                  <span className="flex items-center gap-1">
                    <Gauge className="w-3.5 h-3.5 text-rose-500" />
                    <span>{remaining} km left</span>
                  </span>
                  <span>Goal: {goal} km</span>
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </motion.div>
  );
}
