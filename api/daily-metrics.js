// Vercel Serverless Function: Automated Daily Activity & Sleep Metrics Webhook
// Supports Apple Shortcuts (Apple Health / Zepp), Android Health Connect webhooks, etc.
// Writes to the same Google Sheet ("nutrition" tab) & [ACTIVITY_METRICS: ...] format used by /api/nutrition-data and Telegram bot.

import crypto from 'node:crypto';

const GOOGLE_SCRIPT_URL = process.env.WATER_APPS_SCRIPT_URL || process.env.GOOGLE_SCRIPT_URL;

const MONTHS = {
  jan: 0, january: 0,
  feb: 1, february: 1,
  mar: 2, march: 2,
  apr: 3, april: 3,
  may: 4,
  jun: 5, june: 5,
  jul: 6, july: 6,
  aug: 7, august: 7,
  sep: 8, sept: 8, september: 8,
  oct: 9, october: 9,
  nov: 10, november: 10,
  dec: 11, december: 11
};

const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;
const THIRTY_HOURS_MS = 30 * 60 * 60 * 1000;

/**
 * Parses ISO-8601 timestamps and Apple Shortcuts date text formats
 * (e.g. "7 Dec 2026 at 01:47:00" or "Dec 7, 2026 at 1:47 AM").
 * Assumes Asia/Kolkata (+05:30) whenever no timezone offset is present.
 */
export function parseFlexibleTimestamp(raw) {
  if (raw === undefined || raw === null) return NaN;
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : NaN;

  const normalized = String(raw)
    .replace(/[\u00A0\u202F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (!normalized) return NaN;

  // 1. ISO-8601 with explicit timezone offset (Z or +/-HH:MM or +/-HHMM)
  if (/(?:Z|[+-]\d{2}:?\d{2})$/i.test(normalized)) {
    const ms = Date.parse(normalized);
    if (Number.isFinite(ms)) return ms;
  }

  // 2. ISO-8601 without timezone -> assume +05:30
  if (/^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?)?$/.test(normalized)) {
    const iso = normalized.includes('T') || normalized.includes(' ')
      ? `${normalized.replace(' ', 'T')}+05:30`
      : `${normalized}T00:00:00+05:30`;
    const ms = Date.parse(iso);
    if (Number.isFinite(ms)) return ms;
  }

  // 3. Apple Shortcuts text formats (strip "at" and commas)
  const cleaned = normalized
    .replace(/\bat\b/gi, ' ')
    .replace(/,/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  // Pattern A: "7 Dec 2026 01:47:00" or "7 Dec 2026 1:47 AM"
  let m = cleaned.match(/^(\d{1,2})\s+([A-Za-z]+)\s+(\d{4})\s+(\d{1,2}):(\d{2})(?::(\d{2}))?(?:\s*(AM|PM))?$/i);
  if (m) {
    const day = Number(m[1]);
    const month = MONTHS[m[2].toLowerCase()];
    const year = Number(m[3]);
    let hour = Number(m[4]);
    const minute = Number(m[5]);
    const second = m[6] ? Number(m[6]) : 0;
    const ampm = m[7] ? m[7].toUpperCase() : null;

    if (month !== undefined) {
      if (ampm === 'AM' && hour === 12) hour = 0;
      else if (ampm === 'PM' && hour < 12) hour += 12;
      return Date.UTC(year, month, day, hour, minute, second) - IST_OFFSET_MS;
    }
  }

  // Pattern B: "Dec 7 2026 1:47 AM" or "Dec 7 2026 01:47:00"
  m = cleaned.match(/^([A-Za-z]+)\s+(\d{1,2})\s+(\d{4})\s+(\d{1,2}):(\d{2})(?::(\d{2}))?(?:\s*(AM|PM))?$/i);
  if (m) {
    const month = MONTHS[m[1].toLowerCase()];
    const day = Number(m[2]);
    const year = Number(m[3]);
    let hour = Number(m[4]);
    const minute = Number(m[5]);
    const second = m[6] ? Number(m[6]) : 0;
    const ampm = m[7] ? m[7].toUpperCase() : null;

    if (month !== undefined) {
      if (ampm === 'AM' && hour === 12) hour = 0;
      else if (ampm === 'PM' && hour < 12) hour += 12;
      return Date.UTC(year, month, day, hour, minute, second) - IST_OFFSET_MS;
    }
  }

  const fallbackMs = Date.parse(normalized);
  return Number.isFinite(fallbackMs) ? fallbackMs : NaN;
}

/**
 * Normalizes raw sleep samples (newline-separated "Value|Start|End" or array of objects),
 * filters strictly to /asleep/i stages, applies a rolling 30h lookback window,
 * merges overlapping/contiguous intervals across multiple wearables,
 * and returns total sleep hours rounded to 2 decimal places.
 */
export function processSleepSamples(rawInput, { nowMs = Date.now() } = {}) {
  const rawList = [];

  if (typeof rawInput === 'string') {
    const lines = rawInput.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    for (const line of lines) {
      const parts = line.split('|').map((p) => p.trim());
      if (parts.length >= 3) {
        rawList.push({
          value: parts[0],
          startDate: parts[1],
          endDate: parts[2]
        });
      }
    }
  } else if (Array.isArray(rawInput)) {
    for (const item of rawInput) {
      if (!item || typeof item !== 'object') continue;
      rawList.push({
        value: item.value ?? item.stage ?? item.type ?? '',
        startDate: item.startDate ?? item.start_date ?? item.start,
        endDate: item.endDate ?? item.end_date ?? item.end
      });
    }
  }

  const asleepIntervals = [];
  let latestEndMs = 0;

  for (const sample of rawList) {
    const stageVal = String(sample.value || '').trim();
    if (!/asleep/i.test(stageVal)) continue;

    const startMs = parseFlexibleTimestamp(sample.startDate);
    const endMs = parseFlexibleTimestamp(sample.endDate);
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) continue;

    if (endMs > latestEndMs) latestEndMs = endMs;
    asleepIntervals.push({ start: startMs, end: endMs });
  }

  if (asleepIntervals.length === 0) {
    return {
      sleepHours: 0,
      totalSamples: rawList.length,
      asleepSamples: 0,
      mergedIntervals: 0
    };
  }

  const referenceMs = Math.max(nowMs, latestEndMs);
  const cutoffMs = referenceMs - THIRTY_HOURS_MS;

  const windowed = asleepIntervals
    .filter((iv) => iv.end > cutoffMs)
    .map((iv) => ({
      start: Math.max(iv.start, cutoffMs),
      end: iv.end
    }))
    .sort((a, b) => (a.start - b.start) || (a.end - b.end));

  if (windowed.length === 0) {
    return {
      sleepHours: 0,
      totalSamples: rawList.length,
      asleepSamples: asleepIntervals.length,
      mergedIntervals: 0
    };
  }

  const merged = [{ ...windowed[0] }];
  for (let i = 1; i < windowed.length; i += 1) {
    const curr = windowed[i];
    const last = merged[merged.length - 1];
    if (curr.start <= last.end) {
      last.end = Math.max(last.end, curr.end);
    } else {
      merged.push({ ...curr });
    }
  }

  const totalMs = merged.reduce((sum, iv) => sum + (iv.end - iv.start), 0);
  const sleepHours = Math.round((totalMs / 3600000) * 100) / 100;

  return {
    sleepHours,
    totalSamples: rawList.length,
    asleepSamples: asleepIntervals.length,
    mergedIntervals: merged.length
  };
}

function getISTDateAndTime(dateOverride = null) {
  const istOffsetMs = 5.5 * 60 * 60 * 1000;
  const now = new Date();
  const nowIST = new Date(now.getTime() + (now.getTimezoneOffset() * 60000) + istOffsetMs);

  const yyyy = nowIST.getFullYear();
  const mm = String(nowIST.getMonth() + 1).padStart(2, '0');
  const dd = String(nowIST.getDate()).padStart(2, '0');
  const todayIST = `${yyyy}-${mm}-${dd}`;

  let hours = nowIST.getHours();
  const minutes = String(nowIST.getMinutes()).padStart(2, '0');
  const ampm = hours >= 12 ? 'PM' : 'AM';
  hours = hours % 12 || 12;
  const timeStr = `${String(hours).padStart(2, '0')}:${minutes} ${ampm}`;

  const targetDate = dateOverride || todayIST;
  const timestamp = targetDate === todayIST
    ? now.toISOString()
    : new Date(`${targetDate}T12:00:00+05:30`).toISOString();

  return { todayIST, targetDate, timeStr, timestamp };
}

function normalizeToISTDateStr(val) {
  if (!val) return '';
  const s = String(val).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  const d = new Date(s);
  if (!isNaN(d.getTime())) {
    const istOffsetMs = 5.5 * 60 * 60 * 1000;
    const istDate = new Date(d.getTime() + (d.getTimezoneOffset() * 60000) + istOffsetMs);
    const yyyy = istDate.getFullYear();
    const mm = String(istDate.getMonth() + 1).padStart(2, '0');
    const dd = String(istDate.getDate()).padStart(2, '0');
    return `${yyyy}-${mm}-${dd}`;
  }
  return s.split('T')[0];
}

function timingSafeMatch(provided, expected) {
  const a = Buffer.from(String(provided || ''), 'utf8');
  const b = Buffer.from(String(expected || ''), 'utf8');
  if (a.length === 0 || a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function parseOptionalInt(val) {
  if (val === undefined || val === null || val === '') return null;
  const num = Number(val);
  if (!Number.isFinite(num) || num < 0) return NaN;
  return Math.round(num);
}

function parseOptionalFloat2(val) {
  if (val === undefined || val === null || val === '') return null;
  const num = Number(val);
  if (!Number.isFinite(num) || num < 0) return NaN;
  return Math.round(num * 100) / 100;
}

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-API-Key, Authorization');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed. Use POST.' });
  }

  const expectedKey = String(process.env.METRICS_API_KEY || '').trim();
  if (!expectedKey) {
    return res.status(500).json({ error: 'Server misconfiguration: METRICS_API_KEY is not set.' });
  }

  const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
  const authHeader = String(req.headers.authorization || '').trim();
  const bearerToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  const providedKey = String(req.headers['x-api-key'] || body.sync_token || bearerToken || '').trim();
  if (!timingSafeMatch(providedKey, expectedKey)) {
    return res.status(401).json({ error: 'Unauthorized: Invalid or missing X-API-Key.' });
  }

  if (!GOOGLE_SCRIPT_URL) {
    return res.status(500).json({ error: 'Server misconfiguration: GOOGLE_SCRIPT_URL is not set.' });
  }

  try {
    const userId = String(body.user_id || 'raviteja').trim() || 'raviteja';
    const source = String(body.source || 'webhook').trim() || 'webhook';

    let dateInput = body.date ? String(body.date).trim() : null;
    if (dateInput && !/^\d{4}-\d{2}-\d{2}$/.test(dateInput)) {
      return res.status(400).json({ error: 'Invalid date format. Expected YYYY-MM-DD.' });
    }

    const incomingSteps = parseOptionalInt(body.steps);
    const incomingBurned = parseOptionalInt(body.active_calories ?? body.burned);
    let incomingSleep = parseOptionalFloat2(body.sleep_hours ?? body.sleep);
    let sleepMeta = null;

    const rawSleepInput = body.sleep_raw ?? body.sleep_samples;
    const hasRawSleep = rawSleepInput !== undefined && rawSleepInput !== null &&
      (typeof rawSleepInput === 'string' ? rawSleepInput.trim() !== '' : Array.isArray(rawSleepInput) && rawSleepInput.length > 0);

    if (hasRawSleep) {
      sleepMeta = processSleepSamples(rawSleepInput);
      incomingSleep = sleepMeta.sleepHours;
    }

    if (Number.isNaN(incomingSteps) || Number.isNaN(incomingBurned) || Number.isNaN(incomingSleep)) {
      return res.status(400).json({ error: 'Invalid numeric value in steps, active_calories, or sleep_hours.' });
    }

    if (incomingSteps === null && incomingBurned === null && incomingSleep === null) {
      return res.status(400).json({
        error: 'At least one metric (steps, active_calories, sleep_hours, or sleep_raw) must be provided.'
      });
    }

    const { targetDate, timeStr, timestamp } = getISTDateAndTime(dateInput);

    // 1. Fetch existing rows from Google Sheet ("nutrition") for UPSERT + partial update merge
    let existing = null;
    let existingRowIndex = null;
    try {
      const sheetRes = await fetch(`${GOOGLE_SCRIPT_URL}?sheet=nutrition`, {
        signal: AbortSignal.timeout(8000)
      });
      if (sheetRes.ok) {
        const rawLogs = await sheetRes.json();
        if (Array.isArray(rawLogs)) {
          rawLogs.forEach((r, idx) => {
            const rawMsg = String(r['Raw Message'] || r.rawMessage || r[''] || Object.values(r)[1] || '');
            const actMatch = rawMsg.match(/\[ACTIVITY_METRICS:\s*steps=([^,\s]*),\s*burned=([^,\s]*),\s*sleep=([^\]\s]*)\]/i);
            if (!actMatch) return;

            const rawTs = r['Timestamp'] || r.timestamp || r['Date'] || r.date || r[' '] || Object.values(r)[0] || '';
            const rowDate = normalizeToISTDateStr(rawTs);
            if (rowDate !== targetDate) return;

            const userMatch = rawMsg.match(/\[USER:\s*([^\]]+)\]/i);
            const rowUser = userMatch ? userMatch[1].trim() : 'raviteja';
            if (rowUser !== userId) return;

            const prevSteps = parseInt(actMatch[1], 10);
            const prevBurned = parseInt(actMatch[2], 10);
            const prevSleep = parseFloat(actMatch[3]);

            existing = {
              steps: !isNaN(prevSteps) && prevSteps > 0 ? prevSteps : (existing?.steps ?? null),
              burned: !isNaN(prevBurned) && prevBurned > 0 ? prevBurned : (existing?.burned ?? null),
              sleep: !isNaN(prevSleep) && prevSleep > 0 ? prevSleep : (existing?.sleep ?? null)
            };
            existingRowIndex = idx + 2; // 1-based sheet row (header = row 1)
          });
        }
      }
    } catch (fetchErr) {
      console.warn('Warning: could not pre-read nutrition sheet for upsert merge:', fetchErr.message);
    }

    // 2. Merge partial updates (never overwrite omitted fields with 0)
    const finalSteps = incomingSteps !== null ? incomingSteps : (existing?.steps ?? null);
    const finalBurned = incomingBurned !== null ? incomingBurned : (existing?.burned ?? null);
    const finalSleep = incomingSleep !== null ? incomingSleep : (existing?.sleep ?? null);

    const action = existing ? 'updated' : 'created';

    const summaryParts = [];
    if (finalSteps !== null) summaryParts.push(`${finalSteps.toLocaleString()} steps`);
    if (finalBurned !== null) summaryParts.push(`${finalBurned} kcal burned`);
    if (finalSleep !== null) summaryParts.push(`${finalSleep}h sleep`);

    const structuredMsg =
      `[ACTIVITY_METRICS: steps=${finalSteps !== null ? finalSteps : ''}, burned=${finalBurned !== null ? finalBurned : ''}, sleep=${finalSleep !== null ? finalSleep : ''}]` +
      ` [USER: ${userId}] [SOURCE: ${source}]` +
      ` | Daily Activity & Recovery: ${summaryParts.join(' • ')}`;

    // 3. Write to Google Sheet ("nutrition" tab) with upsert metadata
    const writeRes = await fetch(GOOGLE_SCRIPT_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        sheet: 'nutrition',
        action: existing ? 'upsert_activity' : 'append',
        rowIndex: existingRowIndex,
        userId,
        source,
        timestamp,
        date: targetDate,
        time: timeStr,
        itemName: 'Daily Activity & Recovery',
        brand: source,
        quantity: 1,
        servingUnit: 'day',
        calories: 0,
        protein: 0,
        carbs: 0,
        fats: 0,
        fiber: 0,
        sugar: 0,
        rawMessage: structuredMsg
      }),
      signal: AbortSignal.timeout(10000)
    });

    if (!writeRes.ok) {
      const errText = await writeRes.text();
      return res.status(502).json({ error: `Google Sheet write failed (${writeRes.status}): ${errText}` });
    }

    return res.status(200).json({
      status: 'ok',
      action,
      date: targetDate,
      user_id: userId,
      source,
      metrics: {
        steps: finalSteps,
        active_calories: finalBurned,
        sleep_hours: finalSleep
      },
      ...(sleepMeta ? { sleep_processing: sleepMeta } : {})
    });
  } catch (err) {
    console.error('POST /api/daily-metrics error:', err);
    return res.status(500).json({ error: err.message || 'Internal server error' });
  }
}
