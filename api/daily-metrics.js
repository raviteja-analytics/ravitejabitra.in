// Vercel Serverless Function: Automated Daily Activity & Sleep Metrics Webhook
// Supports Apple Shortcuts (Apple Health / Zepp), Android Health Connect webhooks, etc.
// Writes to the same Google Sheet ("nutrition" tab) & [ACTIVITY_METRICS: ...] format used by /api/nutrition-data and Telegram bot.

import crypto from 'node:crypto';

const GOOGLE_SCRIPT_URL = process.env.WATER_APPS_SCRIPT_URL || process.env.GOOGLE_SCRIPT_URL;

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
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-API-Key');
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

  const providedKey = String(req.headers['x-api-key'] || '').trim();
  if (!timingSafeMatch(providedKey, expectedKey)) {
    return res.status(401).json({ error: 'Unauthorized: Invalid or missing X-API-Key.' });
  }

  if (!GOOGLE_SCRIPT_URL) {
    return res.status(500).json({ error: 'Server misconfiguration: GOOGLE_SCRIPT_URL is not set.' });
  }

  try {
    const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});

    const userId = String(body.user_id || 'raviteja').trim() || 'raviteja';
    const source = String(body.source || 'webhook').trim() || 'webhook';

    let dateInput = body.date ? String(body.date).trim() : null;
    if (dateInput && !/^\d{4}-\d{2}-\d{2}$/.test(dateInput)) {
      return res.status(400).json({ error: 'Invalid date format. Expected YYYY-MM-DD.' });
    }

    const incomingSteps = parseOptionalInt(body.steps);
    const incomingBurned = parseOptionalInt(body.active_calories);
    const incomingSleep = parseOptionalFloat2(body.sleep_hours);

    if (Number.isNaN(incomingSteps) || Number.isNaN(incomingBurned) || Number.isNaN(incomingSleep)) {
      return res.status(400).json({ error: 'Invalid numeric value in steps, active_calories, or sleep_hours.' });
    }

    if (incomingSteps === null && incomingBurned === null && incomingSleep === null) {
      return res.status(400).json({
        error: 'At least one metric (steps, active_calories, or sleep_hours) must be provided.'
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
      }
    });
  } catch (err) {
    console.error('POST /api/daily-metrics error:', err);
    return res.status(500).json({ error: err.message || 'Internal server error' });
  }
}
