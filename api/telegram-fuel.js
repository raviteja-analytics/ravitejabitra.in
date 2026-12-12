// Vercel Serverless Function: Telegram Fuel & Nutrition Bot Webhook
// Handles: 
// 1. Photo upload -> Vision AI parses nutrition label & ALL vital micronutrients -> Saves to Pantry
// 2. Generic whole foods (sweet potato, boiled eggs, apple, chicken breast) -> USDA lookups
// 3. Interactive Telegram Inline Action Buttons -> [ ⚡ Log Today ] vs [ 📦 Save to Pantry ]
// 6. Pantry-First 3-Tier Router -> Deterministic code match + strict LLM disambiguation

import {
  routePantryLookup,
  sanitizeFoodQuery,
  deduplicateCandidates,
  resolvePendingDisambiguation,
  extractPortionPrefix,
  scalePantryPortionInCode
} from './_pantryRouter.js';

function formatBrandItem(brand, itemName) {
  const b = String(brand || '').trim();
  const n = String(itemName || '').trim();
  if (!b || b.toLowerCase() === 'whole food') return n;
  if (n.toLowerCase().startsWith(b.toLowerCase())) return n;
  return `${b} ${n}`;
}

const TELEGRAM_BOT_TOKEN = process.env.TELEGRAM_FUEL_BOT_TOKEN || process.env.TELEGRAM_BOT_TOKEN;
const AUTHORIZED_USER_ID = process.env.TELEGRAM_AUTHORIZED_USER_ID || "1288863066";
const GOOGLE_SCRIPT_URL = process.env.WATER_APPS_SCRIPT_URL || process.env.GOOGLE_SCRIPT_URL;
const GEMINI_API_KEY = process.env.GEMINI_API_KEY;

// Daily Macro Targets (Sports Science & Marathon Fueling)
const DAILY_TARGETS = {
  calories: 2800,
  protein: 150,
  carbs: 380,
  fats: 70,
  fiber: 38,
  sugar: 35,
  waterLiters: 2.5,
  sodiumMg: 3500,
  potassiumMg: 4700,
  magnesiumMg: 420,
  calciumMg: 1000,
  ironMg: 15,
  zincMg: 15,
  omega3Mg: 1500,
  vitaminB12Mcg: 5.0,
  vitaminCMg: 150,
  vitaminD3Iu: 3000,
  creatineG: 5.0
};

// Convert to IST Date & Time
function getISTDateTime(timestampSec) {
  const date = timestampSec ? new Date(timestampSec * 1000) : new Date();
  const istOffsetMs = 5.5 * 60 * 60 * 1000;
  const istDate = new Date(date.getTime() + (date.getTimezoneOffset() * 60000) + istOffsetMs);

  const yyyy = istDate.getFullYear();
  const mm = String(istDate.getMonth() + 1).padStart(2, '0');
  const dd = String(istDate.getDate()).padStart(2, '0');
  const dateStr = `${yyyy}-${mm}-${dd}`;

  let hours = istDate.getHours();
  const minutes = String(istDate.getMinutes()).padStart(2, '0');
  const ampm = hours >= 12 ? 'PM' : 'AM';
  hours = hours % 12;
  hours = hours ? hours : 12;
  const timeStr = `${String(hours).padStart(2, '0')}:${minutes} ${ampm}`;

  return { dateStr, timeStr, istDate };
}

function normalizeToISTDateStr(val) {
  if (!val) return "";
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

// Base + Delta Dynamic Targets Engine (69 kg Runner, 1625 BMR + 350 NEAT baseline)
function calculateDayTargets({ mode = 'run', distanceKm = 10, durationMin = 60, weightKg = 69, temp = 'normal', watchActiveBurn = 0 }) {
  let burnKcal = 0;
  let sweatHrs = 0;
  const isFast = mode === 'rest';
  const protein = isFast ? 125 : 150;
  const fiber = isFast ? 25 : 35;

  if (mode === 'rest') {
    burnKcal = 0;
    sweatHrs = 0;
  } else if (mode === 'strength_upper') {
    burnKcal = 250;
    sweatHrs = 0.75;
  } else if (mode === 'strength_legs') {
    burnKcal = 380;
    sweatHrs = 1.0;
  } else if (mode === 'run') {
    const dist = parseFloat(distanceKm) > 0 ? parseFloat(distanceKm) : 10;
    const dur = parseFloat(durationMin) > 0 ? parseFloat(durationMin) : (dist * 6);
    burnKcal = Math.round(dist * weightKg * 1.0);
    sweatHrs = dur / 60;
  }

  // Clinical Mifflin-St Jeor BMR for male, 29y, 172cm, 69kg = 1625 kcal
  const bmr = 1625;
  const neat = 350;

  // Physiological Energy Balance (Planned-Floor + Watch-Override, Zero NEAT Double-Counting):
  const parsedWatchBurn = Math.max(0, Math.round(parseFloat(watchActiveBurn) || 0));
  const plannedActiveBurn = neat + burnKcal;
  const effectiveActiveBurn = Math.max(plannedActiveBurn, parsedWatchBurn);
  const calories = bmr + effectiveActiveBurn;

  const fats = isFast ? 50 : (mode === 'run' && distanceKm > 10
    ? Math.min(85, Math.round(65 + (distanceKm - 10) * 1.5))
    : 65);
  const carbs = Math.max(0, Math.round((calories - (protein * 4) - (fats * 9)) / 4));

  // Hydration Target Formula (69 kg male):
  // 1. Realistic baseline drinking-water target: 2.5 L/day (accounting for ~0.5–0.7 L from food)
  // 2. Exercise fluid replacement cleanly from run duration (no double-multiplying heat factors):
  //    - Mild (<=24°C): 0.45 L per hour of running
  //    - Hot (>25°C): 0.60 L per hour of running
  // 3. Safety ceiling: hard ceiling of 4.5 L/day to prevent unsafe overhydration
  const isHot = temp === 'hot';
  const sweatRate = isHot ? 0.60 : 0.45;
  const sweatReplacement = sweatHrs * sweatRate;
  const hydroLiters = Math.min(4.5, Math.max(2.5, Math.round((2.5 + sweatReplacement) * 10) / 10));

  const sugar = mode === 'run'
    ? Math.min(140, Math.round(35 + sweatHrs * 25))
    : (isFast ? 25 : 35);
  const sodiumMg = Math.round(2500 + (sweatHrs * 900));

  return {
    mode,
    distanceKm: parseFloat(distanceKm) || 10,
    durationMin: parseFloat(durationMin) || 60,
    burnKcal,
    sweatHrs: Math.round(sweatHrs * 100) / 100,
    sweatReplacement: Math.round(sweatReplacement * 100) / 100,
    sweatRate,
    calories,
    protein,
    carbs,
    fats,
    fiber,
    sugar,
    waterLiters: hydroLiters,
    hydroLiters,
    sodiumMg
  };
}

// In-Memory cache for pending food choices (to stay strictly within Telegram's 64-byte callback_data limit)
const _pendingFoods = new Map();

// In-Memory cache for pending pantry disambiguation prompts (per chatId, 15-min TTL)
const _pendingDisambiguations = new Map();

function storePendingDisambiguation(chatId, state) {
  const key = String(chatId);
  _pendingDisambiguations.set(key, {
    ...state,
    createdAt: Date.now()
  });
}

function getPendingDisambiguation(chatId) {
  const key = String(chatId);
  const entry = _pendingDisambiguations.get(key);
  if (!entry) return null;
  if (Date.now() - entry.createdAt > 15 * 60 * 1000) {
    _pendingDisambiguations.delete(key);
    return null;
  }
  return entry;
}

function clearPendingDisambiguation(chatId) {
  _pendingDisambiguations.delete(String(chatId));
}

function parseDisambiguationFromReplyText(replyText, pantry) {
  if (!replyText || !replyText.includes('Multiple Pantry Matches Found') || !Array.isArray(pantry)) {
    return null;
  }
  const qMatch = replyText.match(/for\s+"([^"]+)"/i);
  const origQuery = qMatch ? qMatch[1] : '';
  const optionLines = replyText.split('\n').filter(l => /^\d+\.\s+/.test(l.trim()));
  const candidates = [];

  for (const line of optionLines) {
    const nameMatch = line.match(/^\d+\.\s+(.+?)\s*\(/);
    if (!nameMatch) continue;
    const displayName = nameMatch[1].trim().toLowerCase();
    const found = pantry.find(p => {
      const full = `${p.brand && p.brand !== 'Whole Food' ? p.brand + ' ' : ''}${p.itemName}`.trim().toLowerCase();
      return full === displayName || p.itemName.toLowerCase() === displayName;
    });
    if (found) candidates.push(found);
  }

  if (candidates.length === 0) return null;
  return { query: origQuery, candidates, explicitAction: null };
}

function storePendingFood(item) {
  const id = Math.random().toString(36).substring(2, 8);
  _pendingFoods.set(id, item);
  setTimeout(() => _pendingFoods.delete(id), 30 * 60 * 1000);

  // Encode safe fallback into string: "id:P_C_F_Cal_Qty_Name" (<52 chars total)
  const shortName = encodeURIComponent((item.itemName || "Item").slice(0, 10));
  const fallbackStr = `${id}:${item.protein || 0}_${item.carbs || 0}_${item.fats || 0}_${item.calories || 0}_${item.quantity || 1}_${shortName}`;
  return fallbackStr.slice(0, 52);
}

function resolvePendingFood(paramStr) {
  if (!paramStr) return null;
  const colonIdx = paramStr.indexOf(":");
  const id = colonIdx !== -1 ? paramStr.slice(0, colonIdx) : paramStr;

  if (_pendingFoods.has(id)) {
    return _pendingFoods.get(id);
  }

  // Fallback if container was cold-started
  if (colonIdx !== -1) {
    const parts = paramStr.slice(colonIdx + 1).split("_");
    if (parts.length >= 6) {
      return {
        protein: parseFloat(parts[0]) || 0,
        carbs: parseFloat(parts[1]) || 0,
        fats: parseFloat(parts[2]) || 0,
        calories: parseFloat(parts[3]) || 0,
        quantity: parseFloat(parts[4]) || 1,
        itemName: decodeURIComponent(parts.slice(5).join("_")),
        servingUnit: "serving",
        brand: "",
        vitalsSummary: ""
      };
    }
  }

  try {
    const json = Buffer.from(paramStr, "base64").toString("utf-8");
    return JSON.parse(json);
  } catch(e) {
    return null;
  }
}

// Telegram Helpers
async function sendTelegramMessage(chatId, text, replyToMsgId = null, replyMarkup = null) {
  if (!TELEGRAM_BOT_TOKEN) {
    console.error("CRITICAL: TELEGRAM_BOT_TOKEN is undefined! Please set TELEGRAM_FUEL_BOT_TOKEN in Vercel.");
    return null;
  }
  try {
    const url = `https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage`;
    const payload = {
      chat_id: chatId,
      text: text,
      parse_mode: "HTML",
      disable_web_page_preview: true
    };
    if (replyToMsgId) {
      payload.reply_to_message_id = replyToMsgId;
      payload.allow_sending_without_reply = true;
    }
    if (replyMarkup) payload.reply_markup = replyMarkup;

    let res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload)
    });
    let data = await res.json();
    if (!data.ok) {
      console.warn("Telegram sendMessage failed with HTML, retrying plain text:", data.description);
      delete payload.parse_mode;
      payload.text = text.replace(/<[^>]*>/g, '');
      delete payload.reply_to_message_id;
      delete payload.reply_markup; // Strip any invalid buttons on retry so text ALWAYS arrives
      const retryRes = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload)
      });
      data = await retryRes.json();
    }
    return data;
  } catch (err) {
    console.error("Telegram send error:", err);
    return null;
  }
}

async function sendTelegramChatAction(chatId, action = "typing") {
  try {
    const url = `https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendChatAction`;
    await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chat_id: chatId, action: action })
    });
  } catch (err) {
    // Non-blocking
  }
}

async function editTelegramMessageText(chatId, messageId, text, replyMarkup = null) {
  try {
    const url = `https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/editMessageText`;
    const payload = {
      chat_id: chatId,
      message_id: messageId,
      text: text,
      parse_mode: "HTML",
      disable_web_page_preview: true
    };
    if (replyMarkup) payload.reply_markup = replyMarkup;

    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload)
    });
    return await res.json();
  } catch (err) {
    console.error("Telegram edit error:", err);
    return null;
  }
}

async function answerTelegramCallbackQuery(callbackQueryId, text = null) {
  try {
    const url = `https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/answerCallbackQuery`;
    const payload = { callback_query_id: callbackQueryId };
    if (text) payload.text = text;
    await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload)
    });
  } catch (err) {
    console.error("Telegram answerCallbackQuery error:", err);
  }
}

// Download Telegram Photo as Base64
async function downloadTelegramPhotoBase64(fileId) {
  try {
    const fileRes = await fetch(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/getFile?file_id=${fileId}`);
    const fileData = await fileRes.json();
    if (!fileData.ok || !fileData.result?.file_path) {
      throw new Error("Failed to get Telegram file path");
    }

    const filePath = fileData.result.file_path;
    const downloadUrl = `https://api.telegram.org/file/bot${TELEGRAM_BOT_TOKEN}/${filePath}`;

    const imgRes = await fetch(downloadUrl);
    const arrayBuffer = await imgRes.arrayBuffer();
    const base64 = Buffer.from(arrayBuffer).toString('base64');
    
    let mimeType = "image/jpeg";
    if (filePath.endsWith(".png")) mimeType = "image/png";
    if (filePath.endsWith(".webp")) mimeType = "image/webp";

    return { base64, mimeType };
  } catch (err) {
    console.error("Error downloading Telegram photo:", err);
    return null;
  }
}

function formatUserFriendlyError(err) {
  const msg = err?.message || String(err || "");
  if (msg.includes("503") || msg.includes("high demand") || msg.includes("UNAVAILABLE")) {
    return "Google AI experienced a temporary server demand spike. Please try again in a moment!";
  }
  if (msg.includes("timeout") || msg.includes("aborted")) {
    return "Analysis timed out due to high network latency. Please try again!";
  }
  try {
    const jsonMatch = msg.match(/\{[\s\S]*\}/);
    if (jsonMatch) {
      const parsed = JSON.parse(jsonMatch[0]);
      if (parsed.error?.message) {
        return parsed.error.message;
      }
    }
  } catch (_) {}
  return msg;
}

// Call Gemini (with verified models, 503 backoff retry, and 25s timeout for vision/JSON)
async function callGemini(contents, generationConfig = null) {
  // Verified live on API key:
  // 1. gemini-2.5-flash: primary vision & JSON model (fast, highly accurate)
  // 2. gemini-3.5-flash-lite: high-speed fallback
  const models = [
    'gemini-2.5-flash',
    'gemini-3.5-flash-lite'
  ];
  let lastError = null;

  for (const model of models) {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${GEMINI_API_KEY}`;
        const body = { contents };
        if (generationConfig) {
          body.generationConfig = {
            ...generationConfig,
            responseMimeType: generationConfig.responseMimeType || generationConfig.response_mime_type || "application/json"
          };
        }

        const res = await fetch(url, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(25000)
        });

        if (!res.ok) {
          const errText = await res.text();
          if (res.status === 503 && attempt === 0) {
            console.warn(`Gemini model ${model} returned 503, retrying in 800ms...`);
            await new Promise(r => setTimeout(r, 800));
            continue;
          }
          throw new Error(`Model ${model} returned ${res.status}: ${errText}`);
        }

        const result = await res.json();
        const text = result.candidates?.[0]?.content?.parts?.[0]?.text;
        if (text) return text;
      } catch (e) {
        lastError = e;
        console.warn(`Gemini model ${model} (attempt ${attempt + 1}) failed:`, e.message);
        if (attempt === 0 && (e.name === 'AbortError' || e.message.includes('timeout'))) {
          // If 25s timed out, don't waste another 25s retrying the same model
          break;
        }
      }
    }
  }

  throw lastError || new Error("All Gemini models failed.");
}

// Call Gemini Vision to Extract Nutrition Facts + Vital Micronutrients from Photo
async function extractNutritionFromImage(base64Data, mimeType, optionalCaption) {
  const prompt = `You are an elite sports nutritionist, culinary scientist, and food vision AI.
Analyze this photo with high mathematical and biological precision.

STEP 1: DETERMINE THE IMAGE TYPE:
- "pantry_label": The photo shows a packaged food nutrition facts table, supplement facts panel, bottle/tub label, or ingredient panel.
- "dish_meal": The photo shows real prepared food, a cooked dish, plate/bowl of food, street food, restaurant meal, fruit, snack, or beverage (e.g. Biryani, Dosa, Chicken Curry, Rice, Roti, Eggs, Salad, Dal, etc.).

STEP 2: IF "dish_meal" (PLATE OF FOOD / PREPARED MEAL / DISH):
${optionalCaption ? `• CRITICAL - USER NOTE / CAPTION PROVIDED: "${optionalCaption}".
  The user typed quantities, weights (e.g. in grams), ingredients, or meal details in their own words.
  TREAT THE USER'S CAPTION AS THE AUTHORITATIVE GROUND TRUTH for:
  - Exact weights/quantities (e.g. "200g chicken curry + 250g cooked rice", "3 rotis", "1 tbsp mustard oil").
  - Specific ingredients, cuts of meat, and cooking oils used.
  Use the photo for visual verification of components, visible sides, raita, salad, and proportions.` : `• No caption provided.
  Visually identify the dish/foods on the plate.
  Estimate the realistic total weight and portion size (in grams and standard household units like "1 plate (~350g)" or "2 medium dosas") based on realistic Indian and global culinary portions.`}
- Calculate accurate sports nutrition values for the entire portion:
  * dishName: Clean, recognizable name of the dish (e.g. "Chicken Biryani with Raita", "Masala Dosa with Sambar", "Chicken Curry with Rice", "Paneer Bhurji with 2 Rotis")
  * portionDescription: Clear summary of portion (e.g. "1 plate (~350g, ~150g chicken + ~200g rice)" or "~200g chicken curry + ~250g rice")
  * ingredientsList: Array of detected or user-specified ingredients with estimated weights (e.g. ["Cooked chicken ~150g", "Cooked white rice ~250g", "Mustard oil ~1 tbsp"])
  * calories: number (total kcal for the portion)
  * protein: number (grams of protein)
  * carbs: number (grams of carbohydrates)
  * fats: number (grams of total fats)
  * fiber: number (grams of dietary fiber)
  * sugar: number (grams of sugar)
  * vitalNutrients: object with key electrolytes & minerals if significant (e.g. {"Sodium": "650 mg", "Potassium": "420 mg", "Iron": "2.5 mg"})

CRITICAL CULINARY ACCURACY FOR STREET FOOD, CHAAT, INDIAN SNACKS & GENERIC FOOD:
- Dahi Puri: 3 pieces contains ONLY ~2.0 to 2.5g protein total (spiced curd, puris, potato filling), ~20-22g carbs, ~3.5-4.5g fat, ~3-4g sugar, ~120-140 kcal. NEVER estimate 7.5g protein for 3 pieces! 6 pieces (1 plate) is ~4.5-5.0g protein, ~240-270 kcal.
- Pani Puri / Golgappa: 6 pieces = ~2.5-3.0g protein, ~30g carbs, ~4g fat, ~2g sugar, ~170-190 kcal.
- Sev Puri: 6 pieces = ~4g protein, ~32g carbs, ~10g fat, ~3g sugar, ~230 kcal.
- Samosa: 1 medium (100g) = ~3.5g protein, ~30g carbs, ~14g fat, ~2g sugar, ~260 kcal.
- REALISTIC SUGAR & PROTEIN:
  * Do NOT inflate sugars for savory street foods. Chutney and curd contribute only 2-4g sugar per plate unless drenched in sugar syrup.
  * Do NOT hallucinate high protein in street food snacks, chaats, or savory pastries.
  * BONE-IN CHICKEN / MEAT: Gross weight with bones has 25-30% inedible bone. E.g., 400g bone-in chicken contains ~280g edible meat = ~55-60g protein (NOT 85-90g). Skinless chicken is lean (~3g fat/100g edible raw meat).

STEP 3: IF "pantry_label" (PACKAGED NUTRITION / SUPPLEMENT FACTS LABEL):
- Identify official single serving (servingUnit, e.g. "50g", "1 scoop (33g)", "1 capsule", "100g").
- Extract root macros strictly matching that servingUnit (NOT 100g values if serving is 50g!).
- Extract per100g object for 100g values.
- Extract vital active ingredients (Omega-3, EPA, DHA, Elemental Magnesium, Creatine, Multivitamins, Sodium, etc.).

Output ONLY a raw, valid JSON object (without markdown fences, no backticks, no other text) with this exact schema:
{
  "imageType": "dish_meal" | "pantry_label",

  // For "dish_meal":
  "dishName": "Name of the dish or meal",
  "portionDescription": "Portion description with weights",
  "ingredientsList": ["Ingredient 1 with weight", "Ingredient 2 with weight"],

  // For "pantry_label":
  "itemName": "Specific product name",
  "brand": "Brand name",
  "category": "Protein | Supplement | Whole Food | Cereal | Dairy | Other",
  "servingUnit": "Official single serving",
  "servingWeight": "Weight in grams/ml if applicable",
  "per100g": {
    "calories": number,
    "protein": number,
    "carbs": number,
    "fats": number,
    "fiber": number,
    "sugar": number,
    "vitalNutrients": {
      "Sodium": "...",
      "Magnesium": "..."
    }
  },
  "aliases": "Comma-separated lowercase keywords",

  // Common to both:
  "calories": number,
  "protein": number,
  "carbs": number,
  "fats": number,
  "fiber": number,
  "sugar": number,
  "vitalNutrients": {
    "Sodium": "...",
    "Potassium": "...",
    "Magnesium": "..."
  }
}`;

  const contents = [
    {
      parts: [
        { text: prompt },
        {
          inline_data: {
            mime_type: mimeType,
            data: base64Data
          }
        }
      ]
    }
  ];

  const rawText = await callGemini(contents, {
    temperature: 0.1,
    response_mime_type: "application/json"
  });

  const cleaned = rawText.trim().replace(/^```json\s*/i, '').replace(/```\s*$/, '').trim();
  return JSON.parse(cleaned);
}

// ════════════════════════════════════════════════════════════════════
// ── PANTRY-FIRST 3-TIER FOOD ANALYSIS ROUTER ───────────────────────
// ════════════════════════════════════════════════════════════════════
// Matching & disambiguation logic lives in ./_pantryRouter.js

// Analyze user food text (Tier 1 Code Match -> Tier 2 Pantry-Only LLM -> Tier 3 AI Fallback)
async function analyzeFoodInput(userText, pantryItems, options = {}) {
  const cleanedText = sanitizeFoodQuery(userText);
  let matchedCandidate = options.forcedPantryItem || null;

  if (!matchedCandidate) {
    const route = await routePantryLookup(cleanedText, pantryItems, callGemini);

    if (route.status === 'PANTRY_ERROR') {
      return { pantryError: true, reason: route.diag?.reason || 'Pantry sheet failed to load', diag: route.diag };
    }

    if (route.status === 'AMBIGUOUS') {
      return { ambiguous: true, candidates: route.candidates, query: cleanedText, diag: route.diag };
    }

    matchedCandidate = route.status === 'MATCH' ? route.matchedItem : null;
  }

  // Deterministic pure-JS scaling for Pantry Matches (prevents AI 10x/100x math hallucinations)
  if (matchedCandidate) {
    const scaled = scalePantryPortionInCode(cleanedText, matchedCandidate);
    if (scaled) {
      return scaled;
    }
  }

  let prompt = '';
  if (matchedCandidate) {
    prompt = `You are an expert sports nutrition analyst.
CRITICAL: The user's input has matched an authoritative item from their personal Pantry Catalog:
${JSON.stringify(matchedCandidate, null, 2)}

User text: "${cleanedText}"

YOUR TASKS:
1. Parse the user's portion/quantity (e.g. "1 scoop", "2 scoops", "100g", "50g", "1 serving", "33g").
2. Compute the exact scale multiplier based on the pantry item's servingUnit/servingWeight.
   - For example: if pantry servingUnit is "50g" and user says "100g", multiplier is 2.0.
   - If pantry servingUnit is "1 scoop (33g)" and user says "1 scoop", multiplier is 1.0.
   - If pantry servingUnit is "100g" and user says "100g", multiplier is 1.0.
3. Multiply the pantry item's calories, protein, carbs, fats, fiber, sugar, and vital nutrients by the multiplier.
4. Output matchedPantry: true, itemName: "${matchedCandidate.itemName}", brand: "${matchedCandidate.brand}".

Return ONLY a raw, valid JSON object (no markdown, no backticks) with this schema:
{
  "matchedPantry": true,
  "itemName": "${matchedCandidate.itemName}",
  "brand": "${matchedCandidate.brand}",
  "category": "${matchedCandidate.category || 'Pantry'}",
  "quantity": number,
  "servingUnit": string,
  "pantryServingUnit": "${matchedCandidate.servingUnit}",
  "calories": number,
  "protein": number,
  "carbs": number,
  "fats": number,
  "fiber": number,
  "sugar": number,
  "vitalNutrients": object,
  "aliases": string
}`;
  } else {
    prompt = `You are an expert sports nutrition & USDA whole food analyst.
NOTICE: The user's input did NOT match any pantry item (or has conflicting cut/preparation/variety with existing catalog items).
You MUST treat this as a fresh whole food, dish, or generic brand lookup using standard USDA / IFCT / sports nutrition ground truth.
CRITICAL:
- Prioritize the exact food variety and explicit modifiers in the current user message (e.g., "cooked basmati rice", "cooked biryani basmati rice", "chicken skinless") rather than collapsing into a generic item.
- DO NOT substitute a different cut, variety, or product (e.g. "chicken skinless" must NOT be treated as "chicken thigh boneless"; "basmati rice" / "biryani basmati rice" must be estimated as that exact variety).

User text: "${cleanedText}"

CRITICAL QUANTITY & USDA LOOKUP RULES:
1. Parse user's portion input (e.g. "100g", "200g", "2 boiled eggs", "150g chicken breast", "1 apple").
2. Standard whole food values:
   - Boiled Egg: 1 egg (50g) = 70 kcal, 6.3g Protein, 0.4g Carbs, 4.8g Fat. (2 eggs = 140 kcal, 12.6g Protein).
   - Chicken Breast (boneless, cooked): 100g = 165 kcal, 31g Protein, 0g Carbs, 3.6g Fat. (1 breast ~172g = 284 kcal, 53.4g Protein).
   - Chicken Thigh / Skinless curry cut (boneless, cooked): 100g = 190 kcal, 24g Protein, 0g Carbs, 9.5g Fat.
   - Bone-in Chicken / With Bones (skinless curry cut, drumsticks, bone-in pieces):
     * In gross weight with bones, ~25% to 30% is inedible bone, so edible meat is only ~70% to 75% of gross weight.
     * Raw skinless chicken edible meat yields ~20g Protein, ~2.5-3.5g Fat, and ~110-120 kcal per 100g edible meat.
     * Example: 400g - 450g chicken with bones contains ~280g - 300g edible meat = ~55g - 60g Protein, ~10-14g Fat, and ~340-390 kcal.
     * NEVER calculate gross bone-in weight as 100% boneless meat (which wrongly doubles/inflates protein to 85-90g)!
   - Boiled Sweet Potato: 100g = 86 kcal, 1.6g Protein, 20g Carbs, 0.1g Fat, 3g Fiber.
   - Apple: 100g = 52 kcal, 0.3g Protein, 13.8g Carbs, 2.4g Fiber.
   - Banana: 100g = 89 kcal, 1.1g Protein, 22.8g Carbs, 2.6g Fiber, 12.2g Sugar.
   - White Rice (cooked): 100g = 130 kcal, 2.7g Protein, 28g Carbs, 0.3g Fat.
3. For Street Foods, Chaat, Indian Snacks & Cooked Dishes:
   - Dahi Puri: 3 pieces contains ONLY ~2.0 to 2.5g protein total (spiced curd, puris, potato filling), ~20-22g carbs, ~3.5-4.5g fat, ~3-4g sugar, ~120-140 kcal. NEVER estimate 7.5g protein for 3 pieces! 6 pieces (1 plate) is ~4.5-5.0g protein, ~240-270 kcal.
   - Pani Puri / Golgappa: 6 pieces = ~2.5-3.0g protein, ~30g carbs, ~4g fat, ~2g sugar, ~170-190 kcal.
   - Sev Puri: 6 pieces = ~4g protein, ~32g carbs, ~10g fat, ~3g sugar, ~230 kcal.
   - Samosa: 1 medium (100g) = ~3.5g protein, ~30g carbs, ~14g fat, ~2g sugar, ~260 kcal.
   - REALISTIC SUGAR & PROTEIN:
     * Do NOT inflate sugars for savory street foods. Chutney and curd contribute only 2-4g sugar per plate unless drenched in sugar syrup.
     * Do NOT hallucinate high protein in street food snacks, chaats, or savory pastries.

Return ONLY a raw, valid JSON object with matchedPantry: false with this schema:
{
  "matchedPantry": false,
  "itemName": string,
  "brand": "Whole Food" or brand name,
  "category": "Whole Food | Protein | Supplement | Fruit | Vegetable | Dairy | Poultry",
  "quantity": number,
  "servingUnit": string,
  "pantryServingUnit": string,
  "calories": number,
  "protein": number,
  "carbs": number,
  "fats": number,
  "fiber": number,
  "sugar": number,
  "vitalNutrients": object,
  "aliases": string
}`;
  }

  const contents = [{ parts: [{ text: prompt }] }];
  const rawText = await callGemini(contents, {
    temperature: 0.1,
    response_mime_type: "application/json"
  });

  const cleaned = rawText.trim().replace(/^```json\s*/i, '').replace(/```\s*$/, '').trim();
  const parsed = JSON.parse(cleaned);
  if (matchedCandidate) {
    parsed.matchedPantry = true;
    parsed.itemName = matchedCandidate.itemName;
    parsed.brand = matchedCandidate.brand;
  }
  return parsed;
}

// Parse EOD Daily Activity, Calories Burned & Sleep Metrics
function parseActivityMetrics(text) {
  if (!text) return null;
  // Clean out square bracket notes like [it will be for yesterday right]
  const clean = text.replace(/\[.*?\]/g, ' ').trim();
  // Normalize commas in numbers e.g. 7,500 -> 7500
  const normalized = clean.replace(/(\d),(\d)/g, (m, p1, p2) => p1 + p2);
  const lines = normalized.split(/[\r\n,;]+/).map(s => s.trim()).filter(Boolean);

  let steps = null;
  let burned = null;
  let sleep = null;

  for (const line of lines) {
    // 1. Steps (e.g. "steps 7000", "7000 steps", "steps: 10k")
    if (steps === null) {
      const m1 = line.match(/(?:^|\b)(?:steps?|step\s*count)[:\s]+([\d.]+)\s*(k)?\b/i);
      const m2 = line.match(/(?:^|\b)([\d.]+)\s*(k)?\s*steps?\b/i);
      const match = m1 || m2;
      if (match) {
        let val = parseFloat(match[1]);
        if (match[2] && match[2].toLowerCase() === 'k') val *= 1000;
        if (!isNaN(val) && val > 0) steps = Math.round(val);
      }
    }

    // 2. Calories Burned (e.g. "calories burned 300", "burned 300", "burn 350 kcal", "active calories 400")
    if (burned === null) {
      const m1 = line.match(/(?:^|\b)(?:calories?\s*burned|cal\s*burned|active\s*calories?|active\s*burn|burned|burn)[:\s]+([\d.]+)\s*(?:kcal|calories|cals)?\b/i);
      const m2 = line.match(/(?:^|\b)([\d.]+)\s*(?:kcal|calories|cals)?\s*(?:calories?\s*burned|cal\s*burned|burned)\b/i);
      const match = m1 || m2;
      if (match) {
        let val = parseFloat(match[1]);
        if (!isNaN(val) && val > 0) burned = Math.round(val);
      }
    }

    // 3. Sleep (e.g. "sleep 7hrs", "sleep 7.5 hrs", "slept 7 hours 30 mins", "sleep 7h", "sleep 8")
    if (sleep === null) {
      const m1 = line.match(/(?:^|\b)(?:sleep|slept)[:\s]+([\d.]+)\s*(?:hrs?|hours?|h)?(?:\s*(\d+)\s*(?:mins?|m))?\b/i);
      const m2 = line.match(/(?:^|\b)([\d.]+)\s*(?:hrs?|hours?|h)\s*(?:of\s*)?(?:sleep|slept)\b/i);
      const match = m1 || m2;
      if (match) {
        let h = parseFloat(match[1]);
        let mins = parseFloat(match[2] || 0);
        if (!isNaN(h) && h > 0) {
          if (!isNaN(mins) && mins > 0) h = h + (mins / 60);
          sleep = Math.round(h * 10) / 10;
        }
      }
    }
  }

  if (steps !== null || burned !== null || sleep !== null) {
    return { steps, burned, sleep };
  }
  return null;
}

// Parse Pantry Rows from Google Sheets
function parsePantryRows(rawPantry) {
  if (!Array.isArray(rawPantry) || rawPantry.length === 0) return [];
  const result = [];
  const firstObj = rawPantry[0];
  const keys = Object.keys(firstObj);
  const isCustomHeader = !keys.includes("Item Name") && !keys.includes("itemName");

  if (isCustomHeader) {
    const vitalsMatch0 = (keys[10] || "").match(/\[Vitals:\s*(.*?)\]/i);
    result.push({
      itemName: keys[0] || "Peanut Butter",
      brand: keys[1] || "",
      servingUnit: keys[2] || "1 serving",
      servingWeight: keys[3] || "",
      calories: Number(keys[4]) || 0,
      protein: Number(keys[5]) || 0,
      carbs: Number(keys[6]) || 0,
      fats: Number(keys[7]) || 0,
      fiber: Number(keys[8]) || 0,
      sugar: Number(keys[9]) || 0,
      vitals: vitalsMatch0 ? vitalsMatch0[1] : "",
      aliases: (keys[10] || "").replace(/\[Vitals:\s*.*?\]/i, '').trim()
    });

    rawPantry.forEach((row) => {
      const vals = Object.values(row);
      const rawAliases = String(vals[10] || "");
      const vitalsMatch = rawAliases.match(/\[Vitals:\s*(.*?)\]/i);
      result.push({
        itemName: String(vals[0] || "Item"),
        brand: String(vals[1] || ""),
        servingUnit: String(vals[2] || "1 serving"),
        servingWeight: String(vals[3] || ""),
        calories: Number(vals[4]) || 0,
        protein: Number(vals[5]) || 0,
        carbs: Number(vals[6]) || 0,
        fats: Number(vals[7]) || 0,
        fiber: Number(vals[8]) || 0,
        sugar: Number(vals[9]) || 0,
        vitals: vitalsMatch ? vitalsMatch[1] : "",
        aliases: rawAliases.replace(/\[Vitals:\s*.*?\]/i, '').trim()
      });
    });
  } else {
    rawPantry.forEach((item) => {
      const rawAliases = item["Aliases"] || item.aliases || "";
      const match = rawAliases.match(/\[Vitals:\s*(.*?)\]/i);
      result.push({
        itemName: item["Item Name"] || item.itemName || "Item",
        brand: item["Brand"] || item.brand || "",
        servingUnit: item["Serving Unit"] || item.servingUnit || "1 serving",
        servingWeight: item["Serving Weight (g/ml)"] || item.servingWeight || "",
        calories: Number(item["Calories (kcal)"] || item.calories) || 0,
        protein: Number(item["Protein (g)"] || item.protein) || 0,
        carbs: Number(item["Carbs (g)"] || item.carbs) || 0,
        fats: Number(item["Fats (g)"] || item.fats) || 0,
        fiber: Number(item["Fiber (g)"] || item.fiber) || 0,
        sugar: Number(item["Sugar (g)"] || item.sugar) || 0,
        vitals: match ? match[1] : "",
        aliases: rawAliases.replace(/\[Vitals:\s*.*?\]/i, '').trim()
      });
    });
  }

  return result;
}

// Fetch Pantry Catalog from Google Sheet (with Retry Guard & Stale-While-Error Cache)
let _pantryCache = null;
let _pantryCacheTime = 0;

async function fetchPantryOnce() {
  const res = await fetch(`${GOOGLE_SCRIPT_URL}?sheet=catalog`, { signal: AbortSignal.timeout(7000) });
  if (!res.ok) {
    throw new Error(`Pantry sheet HTTP ${res.status}`);
  }
  const items = await res.json();
  const parsed = parsePantryRows(items);
  if (!Array.isArray(parsed) || parsed.length === 0) {
    throw new Error('Pantry sheet returned 0 items');
  }
  return parsed;
}

async function getPantryCatalog({ throwOnFailure = false } = {}) {
  const now = Date.now();
  if (_pantryCache && _pantryCache.length > 0 && (now - _pantryCacheTime < 15 * 60 * 1000)) {
    return _pantryCache;
  }

  let lastErr = null;
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const parsed = await fetchPantryOnce();
      _pantryCache = parsed;
      _pantryCacheTime = Date.now();
      return parsed;
    } catch (err) {
      lastErr = err;
      console.warn(`Pantry fetch attempt ${attempt} failed:`, err.message);
      if (attempt === 1) {
        await new Promise(r => setTimeout(r, 600));
      }
    }
  }

  if (_pantryCache && _pantryCache.length > 0) {
    console.warn(`Using stale in-memory pantry cache (${_pantryCache.length} items) after fetch failure: ${lastErr?.message}`);
    return _pantryCache;
  }

  console.error("CRITICAL: Pantry sheet failed to load after retry and no cache is available:", lastErr?.message);
  if (throwOnFailure) {
    throw new Error(`Pantry sheet could not be loaded (${lastErr?.message || 'unknown error'})`);
  }
  return [];
}

// Fetch Today's Nutrition Logs (Fast Path: checks local API first, falls back to raw sheet)
async function getTodayNutritionLogs(todayDateStr) {
  try {
    const res = await fetch("https://www.ravitejabitra.in/api/nutrition-data", { signal: AbortSignal.timeout(6000) });
    if (res.ok) {
      const data = await res.json();
      if (Array.isArray(data.todayLogs) && data.todayLogs.length > 0) {
        return data.todayLogs.map(l => ({
          protein: l.protein || 0,
          calories: l.calories || 0
        }));
      }
    }
  } catch (e) {
    // Fall back to direct sheet
  }

  try {
    const res = await fetch(`${GOOGLE_SCRIPT_URL}?sheet=nutrition`, { signal: AbortSignal.timeout(8000) });
    if (!res.ok) return [];
    const items = await res.json();
    const rawList = Array.isArray(items) ? items : (items.data || []);
    if (!Array.isArray(rawList)) return [];
    return rawList.map(r => {
      const vals = Object.values(r);
      let rawTimestamp = r["Timestamp"] || r.timestamp || r["Date"] || r.date || r[" "] || vals[0] || "";
      let rawMsg = r["Raw Message"] || r.rawMessage || r[""] || vals[1] || vals[0] || "";
      if (typeof rawTimestamp === 'string' && !/^\d{4}-\d{2}-\d{2}/.test(rawTimestamp) && /^\d{4}-\d{2}-\d{2}/.test(rawMsg)) {
        const tmp = rawTimestamp; rawTimestamp = rawMsg; rawMsg = tmp;
      }
      const dStr = normalizeToISTDateStr(rawTimestamp);
      if (dStr !== todayDateStr) return null;

      const pMatch = String(rawMsg).match(/([\d.]+)\s*g\s*P\b/i);
      const calMatch = String(rawMsg).match(/([\d.]+)\s*(?:kcal|calories)\b/i);
      return {
        protein: pMatch ? parseFloat(pMatch[1]) : (Number(r["Protein"] || r.protein) || 0),
        calories: calMatch ? parseFloat(calMatch[1]) : (Number(r["Calories"] || r.calories) || 0)
      };
    }).filter(Boolean);
  } catch (err) {
    console.error("Error fetching nutrition logs:", err.message);
    return [];
  }
}

// Fetch Rich Food Logs for Today (with macro details for interactive editing)
async function getTodayFoodLogs(todayDateStr) {
  try {
    const res = await fetch("https://www.ravitejabitra.in/api/nutrition-data", { signal: AbortSignal.timeout(6000) });
    if (res.ok) {
      const data = await res.json();
      if (Array.isArray(data.todayLogs) && data.todayLogs.length > 0) {
        return data.todayLogs;
      }
    }
  } catch (e) {
    console.warn("Could not fetch from nutrition-data API, reading raw sheet:", e.message);
  }

  try {
    const res = await fetch(`${GOOGLE_SCRIPT_URL}?sheet=nutrition`, { signal: AbortSignal.timeout(8000) });
    if (!res.ok) return [];
    const items = await res.json();
    const rawList = Array.isArray(items) ? items : (items.data || []);
    if (!Array.isArray(rawList)) return [];

    const logs = [];
    for (const r of rawList) {
      const vals = Object.values(r);
      let rawTimestamp = r["Timestamp"] || r.timestamp || r["Date"] || r.date || r[" "] || vals[0] || "";
      let rawMsg = String(r["Raw Message"] || r.rawMessage || r[""] || vals[1] || vals[0] || "");
      if (typeof rawTimestamp === 'string' && !/^\d{4}-\d{2}-\d{2}/.test(rawTimestamp) && /^\d{4}-\d{2}-\d{2}/.test(rawMsg)) {
        const tmp = rawTimestamp; rawTimestamp = rawMsg; rawMsg = tmp;
      }
      const dStr = normalizeToISTDateStr(rawTimestamp);
      if (dStr !== todayDateStr) continue;

      if (rawMsg.includes("[DELETE_LAST]") || rawMsg.includes("[ACTIVITY_METRICS:") || /^(can you\s+)?delete\b/i.test(rawMsg)) {
        if (rawMsg.includes("[DELETE_LAST]") && logs.length > 0) logs.pop();
        continue;
      }

      const delMatch = rawMsg.match(/\[DELETE_ITEM:\s*(.*?)\]/i);
      if (delMatch) {
        const tgt = delMatch[1].toLowerCase().trim();
        for (let k = logs.length - 1; k >= 0; k--) {
          if ((logs[k].itemName || "").toLowerCase().includes(tgt) || tgt.includes((logs[k].itemName || "").toLowerCase())) {
            logs.splice(k, 1);
            break;
          }
        }
        continue;
      }

      const updMatch = rawMsg.match(/\[UPDATE_ITEM:\s*([^|]+)\s*\|\s*(\{.*?\})\]/i);
      if (updMatch) {
        const tgt = updMatch[1].toLowerCase().trim();
        try {
          const patch = JSON.parse(updMatch[2]);
          for (let k = logs.length - 1; k >= 0; k--) {
            if ((logs[k].itemName || "").toLowerCase().includes(tgt) || tgt.includes((logs[k].itemName || "").toLowerCase())) {
              if (patch.quantity !== undefined) logs[k].quantity = Number(patch.quantity);
              if (patch.protein !== undefined) logs[k].protein = Number(patch.protein);
              if (patch.carbs !== undefined) logs[k].carbs = Number(patch.carbs);
              if (patch.fats !== undefined) logs[k].fats = Number(patch.fats);
              if (patch.sugar !== undefined) logs[k].sugar = Number(patch.sugar);
              if (patch.fiber !== undefined) logs[k].fiber = Number(patch.fiber);
              if (patch.calories !== undefined) logs[k].calories = Number(patch.calories);
              break;
            }
          }
        } catch (e) {}
        continue;
      }

      let p = Number(r["Protein"] || r.protein) || 0;
      let c = Number(r["Carbs"] || r.carbs) || 0;
      let f = Number(r["Fats"] || r.fats) || 0;
      let cal = Number(r["Calories"] || r.calories) || 0;
      let s = Number(r["Sugar"] || r.sugar) || 0;
      let fib = Number(r["Fiber"] || r.fiber) || 0;

      const pMatch = rawMsg.match(/([\d.]+)\s*g\s*P\b/i);
      const cMatch = rawMsg.match(/([\d.]+)\s*g\s*C\b/i);
      const fMatch = rawMsg.match(/([\d.]+)\s*g\s*F\b/i);
      const calMatch = rawMsg.match(/([\d.]+)\s*(?:kcal|calories)\b/i);
      const sMatch = rawMsg.match(/([\d.]+)\s*g\s*(?:Sug|Sugar)\b/i);
      const fibMatch = rawMsg.match(/([\d.]+)\s*g\s*(?:Fib|Fiber)\b/i);

      if (pMatch) p = parseFloat(pMatch[1]);
      if (cMatch) c = parseFloat(cMatch[1]);
      if (fMatch) f = parseFloat(fMatch[1]);
      if (calMatch) cal = parseFloat(calMatch[1]);
      if (sMatch) s = parseFloat(sMatch[1]);
      if (fibMatch) fib = parseFloat(fibMatch[1]);

      let itemName = r["Item Name"] || r.itemName || "";
      if (!itemName) {
        const parts = rawMsg.split('|').map(x => x.trim());
        itemName = parts.length > 1 ? parts[1] : parts[0];
      }

      logs.push({
        itemName: String(itemName).trim(),
        brand: String(r["Brand"] || r.brand || ""),
        quantity: Number(r["Quantity"] || r.quantity) || 1,
        servingUnit: String(r["Serving Unit"] || r.servingUnit || "serving"),
        calories: Math.round(cal),
        protein: Math.round(p * 10) / 10,
        carbs: Math.round(c * 10) / 10,
        fats: Math.round(f * 10) / 10,
        sugar: Math.round(s * 10) / 10,
        fiber: Math.round(fib * 10) / 10
      });
    }
    return logs;
  } catch (err) {
    console.error("Error reading food logs:", err);
    return [];
  }
}

// Fetch Today's Nutrition Context (Logs + Dynamic Targets based on Active Day Mode)
async function getTodayContext(todayDateStr) {
  let targets = null;
  let logs = [];
  try {
    const res = await fetch("https://www.ravitejabitra.in/api/nutrition-data", { signal: AbortSignal.timeout(3000) });
    if (res.ok) {
      const data = await res.json();
      if (Array.isArray(data.todayLogs)) {
        logs = data.todayLogs;
      }
      if (data.targets) {
        targets = data.targets;
      }
    }
  } catch (e) {}

  if (logs.length === 0) {
    logs = await getTodayNutritionLogs(todayDateStr);
  }
  if (!targets) {
    targets = calculateDayTargets({ mode: 'run', distanceKm: 10, durationMin: 60 });
  }

  return { logs, targets };
}

// Execute Save to Pantry Sheet
async function saveItemToPantrySheet(item) {
  _pantryCache = null;
  const vitalsSummary = item.vitalsSummary || "";
  await fetch(GOOGLE_SCRIPT_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      sheet: "catalog",
      itemName: item.itemName,
      brand: item.brand || "Whole Food",
      servingUnit: item.servingUnit || "100g",
      servingWeight: item.servingWeight || (item.servingUnit ? item.servingUnit : "100g"),
      calories: item.calories || 0,
      protein: item.protein || 0,
      carbs: item.carbs || 0,
      fats: item.fats || 0,
      fiber: item.fiber || 0,
      sugar: item.sugar || 0,
      aliases: (item.aliases || item.itemName.toLowerCase()) + (vitalsSummary ? ` [Vitals: ${vitalsSummary}]` : ""),
      dateAdded: new Date().toISOString()
    })
  });
}

// Execute Log to Daily Intake Sheet
async function logFoodToDailySheet(item, dateStr, timeStr, rawMessage) {
  const vitalsSummary = item.vitalsSummary || "";
  const structuredMsg = `${rawMessage} | ${item.brand && item.brand !== 'Whole Food' ? item.brand + ' ' : ''}${item.itemName} | ${item.protein}g P | ${item.carbs}g C | ${item.fats}g F | ${item.fiber}g Fib | ${item.sugar}g Sug | ${item.calories} kcal${vitalsSummary ? ` [Vitals: ${vitalsSummary}]` : ''}`;

  await fetch(GOOGLE_SCRIPT_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      sheet: "nutrition",
      timestamp: new Date().toISOString(),
      date: dateStr,
      time: timeStr,
      itemName: item.itemName,
      brand: item.brand || "Whole Food",
      quantity: item.quantity || 1,
      servingUnit: item.servingUnit || "serving",
      calories: item.calories || 0,
      protein: item.protein || 0,
      carbs: item.carbs || 0,
      fats: item.fats || 0,
      fiber: item.fiber || 0,
      sugar: item.sugar || 0,
      rawMessage: structuredMsg
    })
  });
}

// Main Webhook Handler
export default async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");

  if (req.method === "GET") {
    return res.status(200).json({
      status: "online",
      bot: "@raviteja_fuel_bot",
      features: ["Vision AI", "USDA Whole Food Lookup", "Inline Action Buttons", "Live Macro Sync"]
    });
  }

  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method not allowed" });
  }

  const update = req.body;
  if (!update) return res.status(200).send("OK");

  // ════════════════════════════════════════════════════════════════════
  // ── 1. INLINE BUTTON CALLBACK QUERIES (BUTTON TAPS) ───────────────
  // ════════════════════════════════════════════════════════════════════
  if (update.callback_query) {
    const cb = update.callback_query;
    const cbId = cb.id;
    const userId = String(cb.from?.id || "");
    const chatId = cb.message?.chat?.id;
    const messageId = cb.message?.message_id;
    const data = cb.data || "";

    if (userId !== String(AUTHORIZED_USER_ID)) {
      await answerTelegramCallbackQuery(cbId, "⛔ Access restricted");
      return res.status(200).send("OK");
    }

    const { dateStr, timeStr } = getISTDateTime();

    try {
      // Data format: "act:base64Data" or "act:target"
      const colonIdx = data.indexOf(":");
      const action = colonIdx !== -1 ? data.slice(0, colonIdx) : data;

      if (action === "pick_disambig") {
        const rest = data.slice(colonIdx + 1);
        const sepIdx = rest.indexOf(":");
        const pantryIdx = parseInt(sepIdx !== -1 ? rest.slice(0, sepIdx) : rest, 10);
        let portion = "1 serving";
        try {
          portion = sepIdx !== -1 ? decodeURIComponent(rest.slice(sepIdx + 1)) : "1 serving";
        } catch (e) {}

        const pantry = await getPantryCatalog({ throwOnFailure: true });
        const chosenItem = !isNaN(pantryIdx) ? pantry[pantryIdx] : null;
        if (!chosenItem) {
          await answerTelegramCallbackQuery(cbId, "⚠️ Pantry item not found. Please re-send the food text.");
          return res.status(200).send("OK");
        }

        await answerTelegramCallbackQuery(cbId, `Selected ${chosenItem.itemName.slice(0, 20)}...`);
        clearPendingDisambiguation(chatId);

        const chosenName = `${chosenItem.brand && chosenItem.brand !== 'Whole Food' ? chosenItem.brand + ' ' : ''}${chosenItem.itemName}`.trim();
        const analyzed = await analyzeFoodInput(`${portion} ${chosenName}`.trim(), pantry, { forcedPantryItem: chosenItem });

        const vitalsList = [];
        if (analyzed.vitalNutrients && typeof analyzed.vitalNutrients === "object") {
          for (const [k, v] of Object.entries(analyzed.vitalNutrients)) {
            if (v && v !== "0" && v !== "0mg" && v !== 0) vitalsList.push(`${k}: ${v}`);
          }
        }
        const vitalsSummary = vitalsList.join(" | ");
        const compactPayload = {
          itemName: analyzed.itemName,
          brand: analyzed.brand,
          quantity: analyzed.quantity,
          servingUnit: analyzed.servingUnit,
          pantryServingUnit: analyzed.pantryServingUnit,
          calories: analyzed.calories || 0,
          protein: analyzed.protein || 0,
          carbs: analyzed.carbs || 0,
          fats: analyzed.fats || 0,
          sugar: analyzed.sugar || 0,
          fiber: analyzed.fiber || 0,
          matchedPantry: true,
          vitalsSummary
        };

        const shortToken = storePendingFood(compactPayload);
        const vitalsPreview = vitalsList.length > 0 ? `💊 <b>Vitals:</b> <i>${vitalsSummary}</i>\n` : "";
        const matchTag = `📦 <b>Pantry Match:</b> ${formatBrandItem(compactPayload.brand, compactPayload.itemName)}\n`;
        const previewMsg = `🍽️ <b>Nutrition Analysis:</b>\n` +
          `<b>${compactPayload.quantity} ${compactPayload.servingUnit} ${formatBrandItem(compactPayload.brand, compactPayload.itemName)}</b>\n` +
          matchTag + `\n` +
          `• 🥩 <b>Protein:</b> <b>${compactPayload.protein}g</b> • 🍞 <b>Carbs:</b> ${compactPayload.carbs}g\n` +
          `• 🥑 <b>Fats:</b> ${compactPayload.fats}g • 🍬 <b>Sugar:</b> ${compactPayload.sugar}g • 🌾 <b>Fiber:</b> ${compactPayload.fiber}g\n` +
          `• 🔥 <b>Calories:</b> <b>${compactPayload.calories} kcal</b>\n` +
          vitalsPreview +
          `━━━━━━━━━━━━━━━━━━━\n` +
          `<i>What would you like to do with this food?</i>`;

        await editTelegramMessageText(chatId, messageId, previewMsg, {
          inline_keyboard: [
            [{ text: "⚡ Log to Today's Fuel", callback_data: `log:${shortToken}` }],
            [{ text: "✏️ Edit Already Logged Food", callback_data: "menu_edit" }]
          ]
        });
        return res.status(200).send("OK");
      }
      else if (action === "set_mode") {
        const modeParam = data.slice(colonIdx + 1);
        let targetMode = "rest";
        let dist = 0;
        let dur = 0;
        let modeLabel = "Rest / Fast (6–11 PM)";

        if (modeParam === "rest") {
          targetMode = "rest";
          dist = 0;
          dur = 0;
          modeLabel = "Rest / Fast (6–11 PM)";
        } else if (modeParam === "strength_upper") {
          targetMode = "strength_upper";
          dist = 0;
          dur = 0;
          modeLabel = "Strength – Upper";
        } else if (modeParam === "strength_legs") {
          targetMode = "strength_legs";
          dist = 0;
          dur = 0;
          modeLabel = "Strength – Legs / Heavy";
        } else if (modeParam === "run_10_60") {
          targetMode = "run";
          dist = 10;
          dur = 60;
          modeLabel = "Run (10 km, 60 min)";
        } else if (modeParam === "run_15_135") {
          targetMode = "run";
          dist = 15;
          dur = 135;
          modeLabel = "Run (15 km, 135 min)";
        }

        await answerTelegramCallbackQuery(cbId, `Setting day mode to ${modeLabel}...`);

        const t = calculateDayTargets({ mode: targetMode, distanceKm: dist, durationMin: dur, weightKg: 69 });
        const rawMsg = `[DAY_MODE: mode=${targetMode}, dist=${dist}, dur=${dur}]`;

        await fetch(GOOGLE_SCRIPT_URL, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            sheet: "nutrition",
            timestamp: new Date().toISOString(),
            date: dateStr,
            time: timeStr,
            itemName: `Day Mode: ${modeLabel}`,
            brand: "",
            quantity: 0,
            servingUnit: "",
            calories: 0,
            protein: 0,
            carbs: 0,
            fats: 0,
            fiber: 0,
            sugar: 0,
            rawMessage: rawMsg
          })
        });

        const reply = `🎯 <b>Training Day Mode Set: ${modeLabel}</b>\n\n` +
          `• 🔥 <b>Calories:</b> <b>${t.calories.toLocaleString()} kcal</b>\n` +
          `• 🥩 <b>Protein:</b> <b>${t.protein}g</b> • 🍞 <b>Carbs:</b> <b>${t.carbs}g</b> • 🥑 <b>Fats:</b> <b>${t.fats}g</b>\n` +
          `• 💧 <b>Hydration:</b> <b>${t.hydroLiters}L</b> • 🧂 <b>Sodium:</b> <b>${t.sodiumMg.toLocaleString()} mg</b>\n` +
          `• 🌾 <b>Fiber:</b> <b>${t.fiber}g</b> • 🍬 <b>Sugar Cap:</b> <b>${t.sugar}g</b>\n\n` +
          `👉 Live dashboard updated: <a href="https://www.ravitejabitra.in/nutrition">ravitejabitra.in/nutrition</a>`;

        await editTelegramMessageText(chatId, messageId, reply);
        return res.status(200).send("OK");
      }

      if (action === "log") {
        const item = resolvePendingFood(data.slice(colonIdx + 1));
        if (!item) {
          await answerTelegramCallbackQuery(cbId, "⚠️ Item expired or not found. Please re-send the food text!");
          return res.status(200).send("OK");
        }
        await answerTelegramCallbackQuery(cbId, "Logging to today's fuel...");

        // Fetch running totals & dynamic targets BEFORE writing to avoid double-counting / race condition
        const { logs: todayLogs, targets: currentTargets } = await getTodayContext(dateStr);
        const totalP = todayLogs.reduce((sum, r) => sum + (Number(r["Protein"] || r.protein) || 0), 0) + (item.protein || 0);
        const totalCal = todayLogs.reduce((sum, r) => sum + (Number(r["Calories"] || r.calories) || 0), 0) + (item.calories || 0);
        const pTarget = currentTargets.protein || DAILY_TARGETS.protein;
        const calTarget = currentTargets.calories || DAILY_TARGETS.calories;
        const pPct = Math.min(100, Math.round((totalP / pTarget) * 100));

        // Write to sheet
        const logPromise = logFoodToDailySheet(item, dateStr, timeStr, `${item.quantity} ${item.servingUnit} ${item.itemName}`);

        const matchTag = item.matchedPantry
          ? `📦 <b>Pantry Match:</b> ${formatBrandItem(item.brand, item.itemName)}\n`
          : `🤖 <b>AI Estimate</b> (Not in pantry)\n`;

        const confirmation = `⚡ <b>Logged: ${item.quantity} ${item.servingUnit} ${formatBrandItem(item.brand, item.itemName)}</b>\n` +
          matchTag + `\n` +
          `• 🥩 +<b>${item.protein || 0}g</b> Protein • 🍞 +${item.carbs || 0}g Carbs\n` +
          `• 🥑 +${item.fats || 0}g Fat • 🍬 +${item.sugar || 0}g Sugar\n` +
          `• 🔥 +<b>${item.calories || 0}</b> kcal\n` +
          (item.vitalsSummary ? `💊 <i>${item.vitalsSummary}</i>\n` : '') +
          `━━━━━━━━━━━━━━━━━━━\n` +
          `📈 <b>Today's Fuel:</b> <b>${Math.round(totalP)}g</b> / ${pTarget}g Protein (${pPct}%)\n` +
          `🔥 <b>Total Calories:</b> ${Math.round(totalCal)} / ${calTarget} kcal\n\n` +
          `👉 View on site: <a href="https://www.ravitejabitra.in/nutrition">ravitejabitra.in/nutrition</a>`;

        const shortEditName = encodeURIComponent((item.itemName || "item").slice(0, 12));
        const shortDelName = encodeURIComponent((item.itemName || "item").slice(0, 15));
        const replyMarkup = {
          inline_keyboard: [
            [
              { text: `✏️ Adjust Macros / Portions`, callback_data: `pick_edit:${shortEditName}` },
              { text: `🗑️ Delete`, callback_data: `del:${shortDelName}` }
            ]
          ]
        };

        await editTelegramMessageText(chatId, messageId, confirmation, replyMarkup);
        await logPromise;
      } 
      else if (action === "pantry") {
        const item = resolvePendingFood(data.slice(colonIdx + 1));
        if (!item) {
          await answerTelegramCallbackQuery(cbId, "⚠️ Item expired or not found. Please re-send the food text!");
          return res.status(200).send("OK");
        }
        await answerTelegramCallbackQuery(cbId, "Saving to pantry catalog...");
        
        // Single serving representation for pantry
        const pantryItem = {
          ...item,
          servingUnit: item.pantryServingUnit || `${item.quantity} ${item.servingUnit}`
        };
        await saveItemToPantrySheet(pantryItem);

        const card = `📦 <b>Saved to Your Brand Pantry Catalog!</b>\n\n` +
          `🍽️ <b>Food:</b> ${item.brand && item.brand !== 'Whole Food' ? item.brand + ' ' : ''}${item.itemName}\n` +
          `📏 <b>Standard Serving:</b> ${pantryItem.servingUnit}\n` +
          `• 🥩 <b>${item.protein || 0}g</b> Protein • 🍞 <b>${item.carbs || 0}g</b> Carbs\n` +
          `• 🥑 <b>${item.fats || 0}g</b> Fat • 🍬 <b>${item.sugar || 0}g</b> Sugar\n` +
          `• 🔥 <b>${item.calories || 0}</b> kcal\n` +
          (item.vitalsSummary ? `💊 <i>${item.vitalsSummary}</i>\n` : '') +
          `━━━━━━━━━━━━━━━━━━━\n` +
          `💡 <i>You can now log this anytime by texting:</i>\n` +
          `• <code>${item.quantity || 1} ${item.servingUnit} ${item.itemName.toLowerCase()}</code>\n\n` +
          `🌐 View pantry on site: <a href="https://www.ravitejabitra.in/nutrition">ravitejabitra.in/nutrition</a>`;

        await editTelegramMessageText(chatId, messageId, card);
      }
      else if (action === "menu_edit") {
        await answerTelegramCallbackQuery(cbId, "Loading today's food logs...");
        const logs = await getTodayFoodLogs(dateStr);
        if (logs.length === 0) {
          await editTelegramMessageText(
            chatId,
            messageId,
            `✏️ <b>Edit Logged Food</b>\n\nNo food entries logged yet today (${dateStr})!\n\n💡 <i>Text any food (e.g. <code>2 boiled eggs</code> or <code>100g sweet potato</code>) to start logging fuel.</i>`
          );
        } else {
          const buttons = logs.map((l, idx) => {
            const name = l.brand && l.brand !== 'Whole Food' ? `${l.brand} ${l.itemName}` : l.itemName;
            const label = `${idx + 1}. ${name.slice(0, 20)} (${l.protein}g P, ${l.calories} kcal)`;
            const shortName = encodeURIComponent((l.itemName || "item").slice(0, 12));
            return [{
              text: label,
              callback_data: `pick_edit:${shortName}`
            }];
          });
          buttons.push([{ text: "❌ Close Menu", callback_data: "close_menu" }]);

          await editTelegramMessageText(
            chatId,
            messageId,
            `✏️ <b>Select an entry from today to adjust or edit:</b>\n\n` +
            `<i>Found ${logs.length} logged item${logs.length > 1 ? 's' : ''} for today (${dateStr}). Tap the food you want to modify:</i>`,
            { inline_keyboard: buttons }
          );
        }
      }
      else if (action === "pick_edit") {
        let targetName = "";
        try {
          targetName = decodeURIComponent(data.slice(colonIdx + 1).trim());
        } catch (e) {
          targetName = data.slice(colonIdx + 1).trim();
        }
        await answerTelegramCallbackQuery(cbId, `Loading ${targetName.slice(0, 15)}...`);
        const logs = await getTodayFoodLogs(dateStr);
        const entry = logs.find(l => 
          (l.itemName || "").toLowerCase().includes(targetName.toLowerCase()) || 
          targetName.toLowerCase().includes((l.itemName || "").toLowerCase())
        ) || logs[0];

        if (!entry) {
          await editTelegramMessageText(chatId, messageId, `⚠️ Food item "${targetName}" was not found or was deleted.`);
        } else {
          const editMenuText = `✏️ <b>Editing Fuel Entry:</b> <b>${entry.brand && entry.brand !== 'Whole Food' ? entry.brand + ' ' : ''}${entry.itemName}</b>\n` +
            `📏 <b>Logged Portion:</b> ${entry.quantity || 1} ${entry.servingUnit || 'serving'}\n` +
            `━━━━━━━━━━━━━━━━━━━\n` +
            `• 🥩 <b>Protein:</b> <b>${entry.protein || 0}g</b>\n` +
            `• 🍞 <b>Carbs:</b> ${entry.carbs || 0}g\n` +
            `• 🥑 <b>Fats:</b> ${entry.fats || 0}g\n` +
            `• 🍬 <b>Sugar:</b> ${entry.sugar || 0}g\n` +
            `• 🌾 <b>Fiber:</b> ${entry.fiber || 0}g\n` +
            `• 🔥 <b>Calories:</b> <b>${entry.calories || 0} kcal</b>\n` +
            `━━━━━━━━━━━━━━━━━━━\n` +
            `<i>Which value would you like to adjust?</i>`;

          const encoded = encodeURIComponent((entry.itemName || "item").slice(0, 10));
          const replyMarkup = {
            inline_keyboard: [
              [
                { text: `🥩 Adjust Protein (${entry.protein || 0}g)`, callback_data: `adj_f:${encoded}:protein` },
                { text: `🍞 Adjust Carbs (${entry.carbs || 0}g)`, callback_data: `adj_f:${encoded}:carbs` }
              ],
              [
                { text: `🥑 Adjust Fats (${entry.fats || 0}g)`, callback_data: `adj_f:${encoded}:fats` },
                { text: `🍬 Adjust Sugar (${entry.sugar || 0}g)`, callback_data: `adj_f:${encoded}:sugar` }
              ],
              [
                { text: `🌾 Adjust Fiber (${entry.fiber || 0}g)`, callback_data: `adj_f:${encoded}:fiber` },
                { text: `🔥 Adjust Calories (${entry.calories || 0})`, callback_data: `adj_f:${encoded}:calories` }
              ],
              [
                { text: `⚖️ Adjust Quantity (${entry.quantity || 1})`, callback_data: `adj_f:${encoded}:quantity` },
                { text: `🗑️ Delete Entry`, callback_data: `del:${encoded}` }
              ],
              [
                { text: `« Back to Food List`, callback_data: "menu_edit" }
              ]
            ]
          };

          await editTelegramMessageText(chatId, messageId, editMenuText, replyMarkup);
        }
      }
      else if (action === "adj_f") {
        const parts = data.split(":");
        const encodedName = parts[1];
        const field = parts[2];
        let targetName = "";
        try {
          targetName = decodeURIComponent(encodedName);
        } catch (e) {
          targetName = encodedName;
        }
        await answerTelegramCallbackQuery(cbId, `Adjusting ${field}...`);

        const logs = await getTodayFoodLogs(dateStr);
        const entry = logs.find(l => 
          (l.itemName || "").toLowerCase().includes(targetName.toLowerCase()) || 
          targetName.toLowerCase().includes((l.itemName || "").toLowerCase())
        ) || { itemName: targetName, protein: 0, carbs: 0, fats: 0, sugar: 0, fiber: 0, calories: 0, quantity: 1 };

        const currentVal = entry[field] !== undefined ? entry[field] : 0;
        let presets = [];
        let unit = "g";
        let fieldLabel = field.toUpperCase();

        if (field === "protein") {
          unit = "g";
          fieldLabel = "🥩 Protein";
          presets = [
            [{ text: "1.0g", val: "1.0" }, { text: "2.0g", val: "2.0" }, { text: "2.5g", val: "2.5" }, { text: "3.5g", val: "3.5" }],
            [{ text: "5.0g", val: "5.0" }, { text: "10g", val: "10.0" }, { text: "15g", val: "15.0" }, { text: "20g", val: "20.0" }],
            [{ text: "-5.0g", val: "-5.0" }, { text: "-2.0g", val: "-2.0" }, { text: "+2.0g", val: "+2.0" }, { text: "+5.0g", val: "+5.0" }]
          ];
        } else if (field === "sugar") {
          unit = "g";
          fieldLabel = "🍬 Sugar";
          presets = [
            [{ text: "0g", val: "0.0" }, { text: "2.0g", val: "2.0" }, { text: "4.0g", val: "4.0" }, { text: "6.0g", val: "6.0" }],
            [{ text: "-5.0g", val: "-5.0" }, { text: "-2.0g", val: "-2.0" }, { text: "+2.0g", val: "+2.0" }, { text: "+5.0g", val: "+5.0" }]
          ];
        } else if (field === "carbs") {
          unit = "g";
          fieldLabel = "🍞 Carbs";
          presets = [
            [{ text: "10g", val: "10.0" }, { text: "20g", val: "20.0" }, { text: "30g", val: "30.0" }, { text: "45g", val: "45.0" }],
            [{ text: "-10g", val: "-10.0" }, { text: "-5.0g", val: "-5.0" }, { text: "+5.0g", val: "+5.0" }, { text: "+10g", val: "+10.0" }]
          ];
        } else if (field === "fats") {
          unit = "g";
          fieldLabel = "🥑 Fats";
          presets = [
            [{ text: "2.0g", val: "2.0" }, { text: "4.0g", val: "4.0" }, { text: "8.0g", val: "8.0" }, { text: "12g", val: "12.0" }],
            [{ text: "-4.0g", val: "-4.0" }, { text: "-2.0g", val: "-2.0" }, { text: "+2.0g", val: "+2.0" }, { text: "+4.0g", val: "+4.0" }]
          ];
        } else if (field === "fiber") {
          unit = "g";
          fieldLabel = "🌾 Fiber";
          presets = [
            [{ text: "2.0g", val: "2.0" }, { text: "5.0g", val: "5.0" }, { text: "8.0g", val: "8.0" }, { text: "10g", val: "10.0" }],
            [{ text: "-5.0g", val: "-5.0" }, { text: "-2.0g", val: "-2.0" }, { text: "+2.0g", val: "+2.0" }, { text: "+5.0g", val: "+5.0" }]
          ];
        } else if (field === "calories") {
          unit = "kcal";
          fieldLabel = "🔥 Calories";
          presets = [
            [{ text: "100 kcal", val: "100" }, { text: "140 kcal", val: "140" }, { text: "200 kcal", val: "200" }, { text: "280 kcal", val: "280" }],
            [{ text: "-100", val: "-100" }, { text: "-50", val: "-50" }, { text: "+50", val: "+50" }, { text: "+100", val: "+100" }]
          ];
        } else if (field === "quantity") {
          unit = entry.servingUnit || "serving";
          fieldLabel = "⚖️ Quantity";
          presets = [
            [{ text: "0.5", val: "0.5" }, { text: "1.0", val: "1.0" }, { text: "1.5", val: "1.5" }, { text: "2.0", val: "2.0" }],
            [{ text: "-1", val: "-1" }, { text: "-0.5", val: "-0.5" }, { text: "+0.5", val: "+0.5" }, { text: "+1", val: "+1" }]
          ];
        }

        const safeEncoded = encodedName.slice(0, 18);
        const keyboard = presets.map(row => 
          row.map(btn => ({
            text: btn.text,
            callback_data: `apply_adj:${safeEncoded}:${field}:${btn.val}:${currentVal}`
          }))
        );

        keyboard.push([
          { text: `« Back to ${targetName.slice(0, 15)}`, callback_data: `pick_edit:${safeEncoded}` },
          { text: "📋 Food List", callback_data: "menu_edit" }
        ]);

        const promptText = `${fieldLabel} Adjustment for <b>${entry.brand && entry.brand !== 'Whole Food' ? entry.brand + ' ' : ''}${entry.itemName}</b>\n\n` +
          `• Current ${field}: <b>${currentVal} ${unit}</b>\n\n` +
          `<i>Tap a quick preset button below to update:</i>\n\n` +
          `💡 <i>Tip: You can also text <code>/set ${field} &lt;number&gt;</code> anytime (e.g. <code>/set ${field} 2.5</code>)!</i>`;

        await editTelegramMessageText(chatId, messageId, promptText, { inline_keyboard: keyboard });
      }
      else if (action === "apply_adj") {
        const parts = data.split(":");
        const encodedName = parts[1];
        const field = parts[2];
        const rawVal = parts[3];
        const fallbackBaseVal = parts[4] !== undefined && !isNaN(parseFloat(parts[4])) ? parseFloat(parts[4]) : null;
        let targetName = "";
        try {
          targetName = decodeURIComponent(encodedName);
        } catch (e) {
          targetName = encodedName;
        }
        await answerTelegramCallbackQuery(cbId, `Saving adjustment...`);

        const logs = await getTodayFoodLogs(dateStr);
        const entry = logs.find(l => 
          (l.itemName || "").toLowerCase().includes(targetName.toLowerCase()) || 
          targetName.toLowerCase().includes((l.itemName || "").toLowerCase())
        );

        let currentVal = 0;
        if (entry && entry[field] !== undefined) {
          currentVal = Number(entry[field]);
        } else if (fallbackBaseVal !== null) {
          currentVal = fallbackBaseVal;
        }

        let finalVal = parseFloat(rawVal);
        if (rawVal.startsWith("-") || rawVal.startsWith("+")) {
          if (!entry && fallbackBaseVal === null) {
            console.warn(`Could not resolve entry for ${targetName}`);
            await editTelegramMessageText(chatId, messageId, `⚠️ Could not find entry for "${targetName}" to adjust.`);
            return res.status(200).send("OK");
          }
          finalVal = Math.max(0, Math.round((currentVal + parseFloat(rawVal)) * 10) / 10);
        }

        const resolvedItemName = (entry && entry.itemName) || targetName;

        await fetch(GOOGLE_SCRIPT_URL, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            sheet: "nutrition",
            timestamp: new Date().toISOString(),
            date: dateStr,
            time: timeStr,
            itemName: resolvedItemName,
            brand: (entry && entry.brand) || "",
            quantity: field === 'quantity' ? finalVal : 0,
            servingUnit: "",
            calories: field === 'calories' ? finalVal : 0,
            protein: field === 'protein' ? finalVal : 0,
            carbs: field === 'carbs' ? finalVal : 0,
            fats: field === 'fats' ? finalVal : 0,
            fiber: field === 'fiber' ? finalVal : 0,
            sugar: field === 'sugar' ? finalVal : 0,
            rawMessage: `[UPDATE_ITEM: ${resolvedItemName} | {"${field}": ${finalVal}}]`
          })
        });

        const safeEncoded = encodedName.slice(0, 18);
        const replyMarkup = {
          inline_keyboard: [
            [
              { text: `✏️ Adjust Another Macro for ${targetName.slice(0, 14)}`, callback_data: `pick_edit:${safeEncoded}` }
            ],
            [
              { text: `📋 Select Another Food to Edit`, callback_data: "menu_edit" }
            ]
          ]
        };

        const successText = `✅ <b>Adjusted: ${(entry && entry.brand && entry.brand !== 'Whole Food') ? entry.brand + ' ' : ''}${resolvedItemName}</b>\n\n` +
          `• <b>${field.toUpperCase()}:</b> <b>${finalVal}</b> (was ${currentVal})\n\n` +
          `📈 <i>Your live fuel dashboard and breakdown pie charts have recalibrated!</i>\n` +
          `👉 View Live: <a href="https://www.ravitejabitra.in/nutrition">ravitejabitra.in/nutrition</a>`;

        await editTelegramMessageText(chatId, messageId, successText, replyMarkup);
      }
      else if (action === "close_menu") {
        await answerTelegramCallbackQuery(cbId, "Menu closed");
        await editTelegramMessageText(chatId, messageId, `👌 Menu closed. Text <code>/today</code> or <code>/edit</code> anytime!`);
      }
      else if (action === "del") {
        await answerTelegramCallbackQuery(cbId, "Deleting item...");
        let target = "";
        try {
          target = colonIdx !== -1 ? decodeURIComponent(data.slice(colonIdx + 1).trim()) : "";
        } catch (e) {
          target = colonIdx !== -1 ? data.slice(colonIdx + 1).trim() : "";
        }

        await fetch(GOOGLE_SCRIPT_URL, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            sheet: "nutrition",
            timestamp: new Date().toISOString(),
            date: dateStr,
            time: timeStr,
            itemName: "DELETED",
            brand: "",
            quantity: 0,
            servingUnit: "",
            calories: 0,
            protein: 0,
            carbs: 0,
            fats: 0,
            fiber: 0,
            sugar: 0,
            rawMessage: `[DELETE_ITEM: ${target}]`
          })
        });

        const replyMarkup = {
          inline_keyboard: [
            [{ text: `📋 Back to Food List`, callback_data: "menu_edit" }]
          ]
        };

        await editTelegramMessageText(
          chatId,
          messageId,
          `🗑️ <b>Deleted:</b> <i>${target}</i>\n\nYour dashboard has been updated!\n👉 View: <a href="https://www.ravitejabitra.in/nutrition">ravitejabitra.in/nutrition</a>`,
          replyMarkup
        );
      }
    } catch (err) {
      console.error("Callback handling error:", err);
      await answerTelegramCallbackQuery(cbId, "⚠️ Error processing choice");
    }

    return res.status(200).send("OK");
  }

  // ════════════════════════════════════════════════════════════════════
  // ── 2. INCOMING MESSAGES ──────────────────────────────────────────
  // ════════════════════════════════════════════════════════════════════
  const msg = update.message || update.edited_message;
  if (!msg) return res.status(200).send("OK");

  const chatId = msg.chat?.id;
  const userId = String(msg.from?.id || "");
  const messageId = msg.message_id;

  // Security Check
  if (userId !== String(AUTHORIZED_USER_ID)) {
    console.warn(`Unauthorized attempt on Fuel Bot from User ID: ${userId}`);
    await sendTelegramMessage(
      chatId,
      "⛔ <b>Access Restricted</b>\nThis bot is exclusively configured for Ravi Teja Bitra's fuel tracker."
    );
    return res.status(200).send("OK");
  }

  // Send immediate typing action so user/Telegram sees the bot responding instantly
  sendTelegramChatAction(chatId, "typing").catch(() => {});

  const { dateStr, timeStr } = getISTDateTime(msg.date);

  // ── A. PHOTO DETECTED: SMART MEAL LOGGING OR PANTRY REGISTRATION ────
  if (msg.photo && msg.photo.length > 0) {
    await sendTelegramMessage(chatId, "🔍 <i>Analyzing photo & ingredients with Gemini Vision...</i>", messageId);

    try {
      const highestPhoto = msg.photo[msg.photo.length - 1];
      const photoResult = await downloadTelegramPhotoBase64(highestPhoto.file_id);
      if (!photoResult) {
        await sendTelegramMessage(chatId, "❌ Could not download photo from Telegram. Please try sending again.");
        return res.status(200).send("OK");
      }

      const extracted = await extractNutritionFromImage(photoResult.base64, photoResult.mimeType, msg.caption);

      const vitalsList = [];
      if (extracted.vitalNutrients && typeof extracted.vitalNutrients === "object") {
        for (const [k, v] of Object.entries(extracted.vitalNutrients)) {
          if (v && v !== "0" && v !== "0mg" && v !== 0) {
            vitalsList.push(`${k}: ${v}`);
          }
        }
      }
      const vitalsSummaryStr = vitalsList.join(" | ");

      // ── BRANCH 1: PACKAGING / NUTRITION FACTS LABEL -> SAVE TO PANTRY ──
      if (extracted.imageType === "pantry_label") {
        await saveItemToPantrySheet({
          ...extracted,
          vitalsSummary: vitalsSummaryStr
        });

        let vitalsBlock = "";
        if (vitalsList.length > 0) {
          vitalsBlock = `\n💊 <b>Vital Active Ingredients:</b>\n` +
            vitalsList.map(v => `• <b>${v.split(':')[0]}:</b> ${v.split(':').slice(1).join(':').trim()}`).join("\n") + "\n";
        }

        const hasMacros = (extracted.calories > 0 || extracted.protein > 0 || extracted.fats > 0);
        let macrosBlock = "";
        if (hasMacros) {
          macrosBlock = `🥩 <b>Protein:</b> ${extracted.protein}g • 🍞 <b>Carbs:</b> ${extracted.carbs}g • 🥑 <b>Fats:</b> ${extracted.fats}g\n` +
            `🍬 <b>Sugar:</b> ${extracted.sugar || 0}g • 🔥 <b>Calories:</b> ${extracted.calories} kcal\n`;
        }

        const card = `✅ <b>Saved to Your Brand Pantry!</b>\n\n` +
          `📦 <b>Product:</b> ${extracted.brand ? extracted.brand + ' ' : ''}${extracted.itemName}\n` +
          `📏 <b>Serving:</b> ${extracted.servingUnit} ${extracted.servingWeight ? '(' + extracted.servingWeight + ')' : ''}\n` +
          `━━━━━━━━━━━━━━━━━━━\n` +
          vitalsBlock +
          macrosBlock +
          `━━━━━━━━━━━━━━━━━━━\n` +
          `💡 <i>You can now log this anytime by texting:</i>\n` +
          `• <code>1 ${extracted.servingUnit.split(' ')[0]} ${extracted.aliases.split(',')[0].trim()}</code>\n\n` +
          `🌐 View your live dashboard: <a href="https://www.ravitejabitra.in/nutrition">ravitejabitra.in/nutrition</a>`;

        await sendTelegramMessage(chatId, card, messageId);
        return res.status(200).send("OK");
      }

      // ── BRANCH 2: COOKED FOOD / LOCAL DISH / MEAL -> LOG DIRECTLY TO TODAY'S FUEL ──
      const mealName = extracted.dishName || extracted.itemName || "Prepared Meal";
      const portionStr = extracted.portionDescription || extracted.servingUnit || "1 serving";
      const ingredients = Array.isArray(extracted.ingredientsList) && extracted.ingredientsList.length > 0
        ? extracted.ingredientsList
        : [];

      const rawMsgText = msg.caption ? `${mealName} (${msg.caption})` : mealName;

      const compactPayload = {
        itemName: mealName,
        brand: extracted.brand || "",
        quantity: 1,
        servingUnit: portionStr,
        calories: extracted.calories || 0,
        protein: extracted.protein || 0,
        carbs: extracted.carbs || 0,
        fats: extracted.fats || 0,
        sugar: extracted.sugar || 0,
        fiber: extracted.fiber || 0,
        vitalsSummary: vitalsSummaryStr
      };

      // Fetch running totals & dynamic targets BEFORE writing to avoid double-counting / race condition
      const { logs: todayLogs, targets: currentTargets } = await getTodayContext(dateStr);
      const totalP = todayLogs.reduce((sum, r) => sum + (Number(r["Protein"] || r.protein) || 0), 0) + (compactPayload.protein || 0);
      const totalCal = todayLogs.reduce((sum, r) => sum + (Number(r["Calories"] || r.calories) || 0), 0) + (compactPayload.calories || 0);
      const pTarget = currentTargets.protein || DAILY_TARGETS.protein;
      const calTarget = currentTargets.calories || DAILY_TARGETS.calories;
      const pPct = Math.min(100, Math.round((totalP / pTarget) * 100));

      // Directly log to Google Sheets!
      await logFoodToDailySheet(compactPayload, dateStr, timeStr, rawMsgText);

      let ingredientsBlock = "";
      if (ingredients.length > 0) {
        ingredientsBlock = `🥗 <b>Ingredients & Quantities:</b>\n` +
          ingredients.map(ing => `• ${ing}`).join("\n") + "\n";
      }

      let vitalsPreview = "";
      if (vitalsList.length > 0) {
        vitalsPreview = `💊 <b>Vitals:</b> <i>${vitalsSummaryStr}</i>\n`;
      }

      const receipt = `🍽️ <b>Visual Meal Logged: ${mealName}</b>\n` +
        `📏 <b>Portion:</b> ${portionStr}\n` +
        (msg.caption ? `💬 <i>"${msg.caption}"</i>\n` : '') +
        `━━━━━━━━━━━━━━━━━━━\n` +
        ingredientsBlock +
        `• 🥩 +<b>${compactPayload.protein}g</b> Protein • 🍞 +${compactPayload.carbs}g Carbs\n` +
        `• 🥑 +${compactPayload.fats}g Fat • 🍬 +${compactPayload.sugar}g Sugar • 🌾 +${compactPayload.fiber}g Fiber\n` +
        `• 🔥 +<b>${compactPayload.calories}</b> kcal\n` +
        vitalsPreview +
        `━━━━━━━━━━━━━━━━━━━\n` +
        `📈 <b>Today's Fuel:</b> <b>${Math.round(totalP)}g</b> / ${pTarget}g Protein (${pPct}%)\n` +
        `🔥 <b>Total Calories:</b> ${Math.round(totalCal)} / ${calTarget} kcal\n\n` +
        `👉 View & Pie Chart: <a href="https://www.ravitejabitra.in/nutrition">ravitejabitra.in/nutrition</a>`;

      // Provide inline button to Undo / Delete if user wants to remove or change
      const shortDelName = encodeURIComponent((mealName || "Meal").slice(0, 15));
      const replyMarkup = {
        inline_keyboard: [
          [
            { text: `🗑️ Delete "${mealName.slice(0, 18)}"`, callback_data: `del:${shortDelName}` }
          ]
        ]
      };

      await sendTelegramMessage(chatId, receipt, messageId, replyMarkup);
      return res.status(200).send("OK");

    } catch (err) {
      console.error("Error processing photo:", err);
      const friendlyErr = formatUserFriendlyError(err);
      await sendTelegramMessage(chatId, `⚠️ <b>Could not analyze photo</b>: ${friendlyErr}\nMake sure the food or nutrition label is clearly visible!`, messageId);
      return res.status(200).send("OK");
    }
  }

  // ── B. COMMANDS ──────────────────────────────────────────────────
  const text = (msg.text || "").trim();

  if (text === "/start" || text === "/help") {
    const welcome = `⚡ <b>Welcome to Your Personal Fuel & Nutrition Engine!</b>\n\n` +
      `<b>1. Natural Food & Supplement Logging (Interactive Choice Menu):</b>\n` +
      `• Just text any food: <code>100g sweet potato</code>, <code>2 boiled eggs</code>, <code>1 scoop protein</code>, <code>1 cap fish oil</code>\n` +
      `• The bot shows the exact USDA/Pantry nutrition and lets you choose:\n` +
      `  [ ⚡ Log to Today's Fuel ] or [ 📦 Save to Pantry Catalog ]\n\n` +
      `<b>2. Instant One-Shot Commands:</b>\n` +
      `• <code>/log 2 boiled eggs</code> ➔ Logs directly to today\n` +
      `• <code>/save 100g sweet potato</code> ➔ Saves directly to pantry\n\n` +
      `<b>3. Snap Any Label or Meal (Photo):</b>\n` +
      `• Snap packaged product label to auto-register to pantry catalog.\n` +
      `• Snap plate of food (with optional weight notes in caption) to auto-log meals.\n\n` +
      `<b>4. EOD Daily Steps, Calories Burned & Sleep:</b>\n` +
      `• Text at end-of-day (all in one message or separately):\n` +
      `  <code>sleep 7hrs\ncalories burned 300\nsteps 7000</code>\n\n` +
      `<b>Quick Shortcuts:</b>\n` +
      `• <code>/today</code> - Today's running fuel, activity & meals (with 🗑️ delete buttons)\n` +
      `• <code>/mode</code> - Switch training day mode (Rest, Strength Upper, Legs, Run)\n` +
      `• <code>/delete &lt;item&gt;</code> - Delete a specific meal (e.g. <code>/delete oats</code>)\n` +
      `• <code>/undo</code> - Undo last logged meal\n` +
      `• <code>/pantry</code> - View all registered pantry items\n\n` +
      `🌐 Live Dashboard: <a href="https://www.ravitejabitra.in/nutrition">ravitejabitra.in/nutrition</a>`;

    await sendTelegramMessage(chatId, welcome);
    return res.status(200).send("OK");
  }

  if (text === "/pantry" || text === "/catalog") {
    const pantry = await getPantryCatalog();
    if (pantry.length === 0) {
      await sendTelegramMessage(chatId, "📦 <b>Your Pantry is empty!</b>\nSnap a photo or text <code>/save 100g sweet potato</code> to register your first item.");
      return res.status(200).send("OK");
    }

    let list = `📦 <b>Your Registered Brand Pantry (${pantry.length} items):</b>\n\n`;
    pantry.forEach((item, idx) => {
      const p = item["Protein (g)"] || item.protein || 0;
      const c = item["Calories (kcal)"] || item.calories || 0;
      const s = item["Sugar (g)"] || item.sugar || 0;
      const brand = item["Brand"] || item.brand || "";
      const name = item["Item Name"] || item.itemName || "Item";
      const unit = item["Serving Unit"] || item.servingUnit || "";
      const rawAliases = item["Aliases"] || item.aliases || "";

      let vitalNote = "";
      const vitalsMatch = rawAliases.match(/\[Vitals:\s*(.*?)\]/i);
      if (vitalsMatch) {
        vitalNote = `\n      💊 <i>${vitalsMatch[1]}</i>`;
      }

      list += `<b>${idx + 1}. ${brand && brand !== 'Whole Food' ? brand + ' ' : ''}${name}</b>\n` +
        `   • 📏 ${unit}` + (p > 0 || c > 0 ? ` ➔ 🥩 <b>${p}g P</b> | 🍬 ${s}g S | 🔥 ${c} kcal` : '') +
        `${vitalNote}\n`;
    });
    list += `\n💡 <i>Snap a photo or text e.g. <code>/save 100g sweet potato</code> to add more!</i>`;
    await sendTelegramMessage(chatId, list);
    return res.status(200).send("OK");
  }

  if (text === "/today" || text === "/macros" || text === "/meals") {
    let detailedLogs = [];
    let todayAct = null;
    let currentTargets = DAILY_TARGETS;
    try {
      const res = await fetch(`https://www.ravitejabitra.in/api/nutrition-data`);
      if (res.ok) {
        const data = await res.json();
        detailedLogs = data.todayLogs || [];
        todayAct = data.todayActivity || null;
        if (data.targets) currentTargets = data.targets;
      }
    } catch(e) {}

    const totalP = detailedLogs.reduce((sum, r) => sum + (r.protein || 0), 0);
    const totalC = detailedLogs.reduce((sum, r) => sum + (r.carbs || 0), 0);
    const totalF = detailedLogs.reduce((sum, r) => sum + (r.fats || 0), 0);
    const totalS = detailedLogs.reduce((sum, r) => sum + (r.sugar || 0), 0);
    const totalCal = detailedLogs.reduce((sum, r) => sum + (r.calories || 0), 0);

    const pTarget = currentTargets.protein || DAILY_TARGETS.protein;
    const cTarget = currentTargets.carbs || DAILY_TARGETS.carbs;
    const fTarget = currentTargets.fats || DAILY_TARGETS.fats;
    const sTarget = currentTargets.sugar || DAILY_TARGETS.sugar;
    const calTarget = currentTargets.calories || DAILY_TARGETS.calories;

    let mealsList = "";
    const inlineButtons = [];

    if (detailedLogs.length > 0) {
      mealsList = `\n<b>🍽️ Today's Logged Meals (${detailedLogs.length}):</b>\n`;
      detailedLogs.forEach((l, i) => {
        mealsList += `${i + 1}. <b>${l.quantity ? l.quantity + ' ' : ''}${l.servingUnit ? l.servingUnit + ' ' : ''}${l.itemName}</b>` +
          ` ➔ 🥩 ${l.protein}g P | 🔥 ${l.calories} kcal\n`;

        const shortName = (l.itemName || "item").slice(0, 15);
        inlineButtons.push([{
          text: `🗑️ Delete ${shortName}`,
          callback_data: `del:${encodeURIComponent(shortName)}`
        }]);
      });
    } else {
      mealsList = `\n<i>No meals logged yet today.</i>\n`;
    }

    let actSummary = "";
    if (todayAct && (todayAct.steps > 0 || todayAct.caloriesBurned > 0 || todayAct.sleepHours > 0)) {
      const parts = [];
      if (todayAct.steps > 0) parts.push(`👣 <b>${todayAct.steps.toLocaleString()}</b> steps`);
      if (todayAct.caloriesBurned > 0) parts.push(`🔥 <b>${todayAct.caloriesBurned}</b> kcal burned`);
      if (todayAct.sleepHours > 0) parts.push(`😴 <b>${todayAct.sleepHours}h</b> sleep`);
      actSummary = `\n🏃‍♂️ <b>Daily Activity & Recovery:</b>\n• ` + parts.join(' • ') + `\n`;
      if (todayAct.caloriesBurned > 0 && totalCal > 0) {
        actSummary += `• ⚖️ <b>Net Calorie Balance:</b> ${Math.round(totalCal - todayAct.caloriesBurned)} Net kcal\n`;
      }
    }

    const summary = `📊 <b>Today's Fuel Summary</b>\n` +
      mealsList +
      actSummary +
      `\n━━━━━━━━━━━━━━━━━━━\n` +
      `🥩 <b>Protein:</b> ${Math.round(totalP)}g / ${pTarget}g (${Math.min(100, Math.round((totalP/pTarget)*100))}%)` + (totalP >= pTarget ? ' 🏆' : '') + `\n` +
      `🍞 <b>Carbs:</b> ${Math.round(totalC)}g / ${cTarget}g\n` +
      `🥑 <b>Fats:</b> ${Math.round(totalF)}g / ${fTarget}g\n` +
      `🍬 <b>Sugar:</b> ${Math.round(totalS * 10) / 10}g / ${sTarget}g\n` +
      `🔥 <b>Calories:</b> ${Math.round(totalCal)} kcal / ${calTarget} kcal\n\n` +
      `💡 <i>To delete an item, tap its button above or text:</i>\n` +
      `• <code>/delete oats</code>\n` +
      `• <code>/undo</code> (removes last entry)\n\n` +
      `🌐 Live Dashboard: <a href="https://www.ravitejabitra.in/nutrition">ravitejabitra.in/nutrition</a>`;

    const replyMarkup = inlineButtons.length > 0 ? { inline_keyboard: inlineButtons } : null;
    await sendTelegramMessage(chatId, summary, messageId, replyMarkup);
    return res.status(200).send("OK");
  }

  // ── DELETE / REMOVE / UNDO COMMANDS ──
  const isDeleteCmd = /^\/(delete|remove|undo)\b/i.test(text) || /^delete\b/i.test(text) || /^remove\b/i.test(text);
  if (isDeleteCmd) {
    const targetItem = text.replace(/^(\/)?(delete|remove|undo)\s*/i, '').trim();

    if (!targetItem || text.toLowerCase() === "/undo") {
      await fetch(GOOGLE_SCRIPT_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          sheet: "nutrition",
          timestamp: new Date().toISOString(),
          date: dateStr,
          time: timeStr,
          itemName: "DELETED",
          brand: "",
          quantity: 0,
          servingUnit: "",
          calories: 0,
          protein: 0,
          carbs: 0,
          fats: 0,
          fiber: 0,
          sugar: 0,
          rawMessage: `[DELETE_LAST]`
        })
      });

      await sendTelegramMessage(chatId, "🗑️ <b>Last food entry removed/undone!</b>\nYour live dashboard has been updated: <a href=\"https://www.ravitejabitra.in/nutrition\">ravitejabitra.in/nutrition</a>", messageId);
      return res.status(200).send("OK");
    }

    // Delete specific item by name
    await fetch(GOOGLE_SCRIPT_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        sheet: "nutrition",
        timestamp: new Date().toISOString(),
        date: dateStr,
        time: timeStr,
        itemName: "DELETED",
        brand: "",
        quantity: 0,
        servingUnit: "",
        calories: 0,
        protein: 0,
        carbs: 0,
        fats: 0,
        fiber: 0,
        sugar: 0,
        rawMessage: `[DELETE_ITEM: ${targetItem}]`
      })
    });

    await sendTelegramMessage(
      chatId,
      `🗑️ <b>Removed:</b> <i>"${targetItem}"</i> from today's fuel!\n\nYour live dashboard has recalculated: <a href="https://www.ravitejabitra.in/nutrition">ravitejabitra.in/nutrition</a>`,
      messageId
    );
    return res.status(200).send("OK");
  }

  // ── /mode COMMAND (TRAINING LOAD DAY MODE SELECTOR) ──
  const isModeCmd = /^\/(mode|daymode|target|targets)\b/i.test(text);
  if (isModeCmd) {
    const param = text.replace(/^\/(mode|daymode|target|targets)\s*/i, '').trim();

    if (!param) {
      // Show interactive mode selection buttons
      const modeMenu = {
        inline_keyboard: [
          [
            { text: "🧘 Rest / Fast (6–11 PM)", callback_data: "set_mode:rest" },
            { text: "🏋️ Strength – Upper", callback_data: "set_mode:strength_upper" }
          ],
          [
            { text: "🦵 Strength – Legs / Heavy", callback_data: "set_mode:strength_legs" },
            { text: "🏃 10K Run (60 min)", callback_data: "set_mode:run_10_60" }
          ],
          [
            { text: "🏃 Long Run (15K, 135 min)", callback_data: "set_mode:run_15_135" }
          ]
        ]
      };

      const msg = `🎯 <b>Select Training Day Mode</b>\n\n` +
        `Scale your daily targets (Calories, Carbs, Hydro, Sodium, Sugar, Fiber) to match today's scheduled training load.\n\n` +
        `• <b>🧘 Rest / Fast:</b> 1,994 kcal | 125g P | 261g C | 50g F | 3.2L Hydro\n` +
        `• <b>🏋️ Upper Body:</b> 2,244 kcal | 150g P | 265g C | 65g F | 3.7L Hydro\n` +
        `• <b>🦵 Legs / Heavy:</b> 2,374 kcal | 150g P | 297g C | 65g F | 3.9L Hydro\n` +
        `• <b>🏃 10K Run (60m):</b> 2,684 kcal | 150g P | 375g C | 65g F | 3.9L Hydro\n` +
        `• <b>🏃 15K Long Run (135m):</b> 3,029 kcal | 150g P | 443g C | 73g F | 4.7L Hydro\n\n` +
        `💡 <i>Or text directly:</i> <code>/mode run 12km 75m</code> <i>or</i> <code>/mode legs</code>`;

      await sendTelegramMessage(chatId, msg, messageId, modeMenu);
      return res.status(200).send("OK");
    }

    // Direct mode text e.g. "/mode rest", "/mode legs", "/mode run 10 60"
    let targetMode = "run";
    let dist = 10;
    let dur = 60;
    let modeLabel = "Run (10 km, 60 min)";

    const lowerParam = param.toLowerCase();
    if (lowerParam.includes("rest") || lowerParam.includes("fast")) {
      targetMode = "rest";
      dist = 0;
      dur = 0;
      modeLabel = "Rest / Fast (6–11 PM)";
    } else if (lowerParam.includes("upper")) {
      targetMode = "strength_upper";
      dist = 0;
      dur = 0;
      modeLabel = "Strength – Upper";
    } else if (lowerParam.includes("leg") || lowerParam.includes("heavy")) {
      targetMode = "strength_legs";
      dist = 0;
      dur = 0;
      modeLabel = "Strength – Legs / Heavy";
    } else if (lowerParam.includes("run")) {
      targetMode = "run";
      const nums = param.match(/[\d.]+/g);
      if (nums && nums.length >= 2) {
        dist = parseFloat(nums[0]) || 10;
        dur = parseFloat(nums[1]) || (dist * 6);
      } else if (nums && nums.length === 1) {
        dist = parseFloat(nums[0]) || 10;
        dur = dist * 6;
      }
      modeLabel = `Run (${dist} km, ${dur} min)`;
    }

    const t = calculateDayTargets({ mode: targetMode, distanceKm: dist, durationMin: dur, weightKg: 69 });
    const rawMsg = `[DAY_MODE: mode=${targetMode}, dist=${dist}, dur=${dur}]`;

    await fetch(GOOGLE_SCRIPT_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        sheet: "nutrition",
        timestamp: new Date().toISOString(),
        date: dateStr,
        time: timeStr,
        itemName: `Day Mode: ${modeLabel}`,
        brand: "",
        quantity: 0,
        servingUnit: "",
        calories: 0,
        protein: 0,
        carbs: 0,
        fats: 0,
        fiber: 0,
        sugar: 0,
        rawMessage: rawMsg
      })
    });

    const reply = `🎯 <b>Training Day Mode Set: ${modeLabel}</b>\n\n` +
      `• 🔥 <b>Calories:</b> <b>${t.calories.toLocaleString()} kcal</b>\n` +
      `• 🥩 <b>Protein:</b> <b>${t.protein}g</b> • 🍞 <b>Carbs:</b> <b>${t.carbs}g</b> • 🥑 <b>Fats:</b> <b>${t.fats}g</b>\n` +
      `• 💧 <b>Hydration:</b> <b>${t.hydroLiters}L</b> • 🧂 <b>Sodium:</b> <b>${t.sodiumMg.toLocaleString()} mg</b>\n` +
      `• 🌾 <b>Fiber:</b> <b>${t.fiber}g</b> • 🍬 <b>Sugar Cap:</b> <b>${t.sugar}g</b>\n\n` +
      `👉 Live dashboard updated: <a href="https://www.ravitejabitra.in/nutrition">ravitejabitra.in/nutrition</a>`;

    await sendTelegramMessage(chatId, reply, messageId);
    return res.status(200).send("OK");
  }

  // ── B.5. EOD DAILY ACTIVITY, CALORIES BURNED & SLEEP TRACKING ─────
  const activity = parseActivityMetrics(text);
  if (activity) {
    const structuredMsg = `[ACTIVITY_METRICS: steps=${activity.steps !== null ? activity.steps : ''}, burned=${activity.burned !== null ? activity.burned : ''}, sleep=${activity.sleep !== null ? activity.sleep : ''}] | Daily Activity & Recovery: ${activity.steps ? activity.steps.toLocaleString() + ' steps' : ''}${activity.burned ? ' • ' + activity.burned + ' kcal burned' : ''}${activity.sleep ? ' • ' + activity.sleep + 'h sleep' : ''}`;

    await fetch(GOOGLE_SCRIPT_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        sheet: "nutrition",
        timestamp: new Date().toISOString(),
        date: dateStr,
        time: timeStr,
        itemName: "Daily Activity & Recovery",
        brand: "Activity Tracker",
        quantity: 1,
        servingUnit: "day",
        calories: 0,
        protein: 0,
        carbs: 0,
        fats: 0,
        fiber: 0,
        sugar: 0,
        rawMessage: structuredMsg
      })
    });

    // Fetch running food calories to show net energy balance
    let totalFoodCal = 0;
    try {
      const logs = await getTodayNutritionLogs(dateStr);
      totalFoodCal = logs.reduce((sum, r) => sum + (Number(r["Calories"] || r.calories) || 0), 0);
    } catch(e) {}

    const stepsStr = activity.steps !== null
      ? `👣 <b>Steps:</b> <b>${activity.steps.toLocaleString()}</b> / 10,000 (${Math.min(100, Math.round((activity.steps / 10000) * 100))}%)`
      : '';
    const burnStr = activity.burned !== null
      ? `🔥 <b>Active Burned:</b> <b>${activity.burned} kcal</b>`
      : '';
    const sleepStr = activity.sleep !== null
      ? `😴 <b>Sleep Duration:</b> <b>${activity.sleep} hrs</b> <i>(Yesterday's Rest • CNS Repair)</i>`
      : '';

    let netBalanceStr = '';
    if (activity.burned !== null) {
      const tdee = 1625 + activity.burned;
      if (totalFoodCal > 0) {
        const net = Math.round(totalFoodCal - tdee);
        netBalanceStr = `\n⚖️ <b>Net Energy Balance (TDEE):</b>\n• Food: <b>${Math.round(totalFoodCal)} kcal</b> / Target: <b>${tdee} kcal</b> (1625 BMR + ${activity.burned} Watch Burn)\n• Status: <b>${net >= 0 ? `+${net} kcal Surplus` : `${net} kcal Deficit`}</b>\n`;
      } else {
        netBalanceStr = `\n🎯 <b>Updated Daily Target (TDEE):</b> <b>${tdee} kcal</b> (1,625 BMR + ${activity.burned} Watch Burn • Zero NEAT double-counting)\n`;
      }
    }

    const receipt = `🏃‍♂️ <b>Daily Activity & Recovery Logged!</b>\n\n` +
      [stepsStr, burnStr, sleepStr].filter(Boolean).join('\n') + `\n` +
      `━━━━━━━━━━━━━━━━━━━\n` +
      netBalanceStr +
      `📅 <b>Date:</b> ${dateStr}\n\n` +
      `👉 View Live Cards: <a href="https://www.ravitejabitra.in/nutrition">ravitejabitra.in/nutrition</a>`;

    await sendTelegramMessage(chatId, receipt, messageId);
    return res.status(200).send("OK");
  }

  // ── B.6. EDIT / ADJUST LOGGED FOOD COMMANDS ─────────────────────
  if (text === "/edit" || text === "/modify" || text === "/adjust") {
    const logs = await getTodayFoodLogs(dateStr);
    if (logs.length === 0) {
      await sendTelegramMessage(
        chatId,
        `✏️ <b>Edit Logged Food</b>\n\nNo food entries logged yet today (${dateStr})!\n\n💡 <i>Text any food (e.g. <code>2 boiled eggs</code> or <code>100g sweet potato</code>) to start logging fuel.</i>`,
        messageId
      );
      return res.status(200).send("OK");
    }

    const buttons = logs.map((l, idx) => {
      const name = l.brand && l.brand !== 'Whole Food' ? `${l.brand} ${l.itemName}` : l.itemName;
      const label = `${idx + 1}. ${name.slice(0, 20)} (${l.protein}g P, ${l.calories} kcal)`;
      return [{
        text: label,
        callback_data: `pick_edit:${encodeURIComponent(l.itemName)}`
      }];
    });

    buttons.push([{ text: "❌ Close Menu", callback_data: "close_menu" }]);

    await sendTelegramMessage(
      chatId,
      `✏️ <b>Select an entry from today to adjust or edit:</b>\n\n` +
      `<i>Found ${logs.length} logged item${logs.length > 1 ? 's' : ''} for today (${dateStr}). Tap the food you want to modify:</i>`,
      messageId,
      { inline_keyboard: buttons }
    );
    return res.status(200).send("OK");
  }

  // Handle /set <field> <value> or /set <item> <field> <value>
  if (text.startsWith("/set ") || text.startsWith("set ")) {
    const cleanCmd = text.replace(/^\/?set\s+/i, '').trim();
    const parts = cleanCmd.split(/\s+/);
    let targetItem = "";
    let field = "";
    let val = null;

    if (parts.length === 2) {
      field = parts[0].toLowerCase();
      val = parseFloat(parts[1]);
    } else if (parts.length >= 3) {
      val = parseFloat(parts[parts.length - 1]);
      field = parts[parts.length - 2].toLowerCase();
      targetItem = parts.slice(0, parts.length - 2).join(" ");
    }

    const fieldMap = {
      p: "protein", protein: "protein",
      c: "carbs", carb: "carbs", carbs: "carbs",
      f: "fats", fat: "fats", fats: "fats",
      fib: "fiber", fiber: "fiber",
      cal: "calories", cals: "calories", calorie: "calories", calories: "calories",
      s: "sugar", sug: "sugar", sugar: "sugar",
      qty: "quantity", quantity: "quantity"
    };

    const validField = fieldMap[field];
    if (validField && !isNaN(val)) {
      const logs = await getTodayFoodLogs(dateStr);
      let targetEntry = null;
      if (targetItem) {
        targetEntry = logs.find(l => (l.itemName || "").toLowerCase().includes(targetItem.toLowerCase()));
      }
      if (!targetEntry && logs.length > 0) {
        targetEntry = logs[logs.length - 1];
      }

      if (targetEntry) {
        const itemResolved = targetEntry.itemName;
        await fetch(GOOGLE_SCRIPT_URL, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            sheet: "nutrition",
            timestamp: new Date().toISOString(),
            date: dateStr,
            time: timeStr,
            itemName: itemResolved,
            brand: "",
            quantity: validField === 'quantity' ? val : 0,
            servingUnit: "",
            calories: validField === 'calories' ? val : 0,
            protein: validField === 'protein' ? val : 0,
            carbs: validField === 'carbs' ? val : 0,
            fats: validField === 'fats' ? val : 0,
            fiber: validField === 'fiber' ? val : 0,
            sugar: validField === 'sugar' ? val : 0,
            rawMessage: `[UPDATE_ITEM: ${itemResolved} | {"${validField}": ${val}}]`
          })
        });

        const receipt = `✅ <b>Adjusted: ${itemResolved}</b>\n\n` +
          `• <b>${validField.toUpperCase()}:</b> set to <b>${val}</b>\n\n` +
          `📈 <i>Your live dashboard has updated!</i>\n` +
          `👉 View: <a href="https://www.ravitejabitra.in/nutrition">ravitejabitra.in/nutrition</a>`;

        const replyMarkup = {
          inline_keyboard: [
            [{ text: `✏️ Adjust Another Macro`, callback_data: `pick_edit:${encodeURIComponent((itemResolved || "item").slice(0, 12))}` }],
            [{ text: `📋 Food List`, callback_data: "menu_edit" }]
          ]
        };

        await sendTelegramMessage(chatId, receipt, messageId, replyMarkup);
        return res.status(200).send("OK");
      }
    }
  }

  // ── C. USER SENT FOOD TEXT: PROCESS VIA USDA / PANTRY ────────────
  try {
    // Check for explicit prefix shortcuts & apply input hygiene
    let explicitAction = null;
    let queryText = sanitizeFoodQuery(text);

    if (queryText.toLowerCase().startsWith("/save ") || queryText.toLowerCase().startsWith("/add ")) {
      explicitAction = "pantry";
      queryText = sanitizeFoodQuery(queryText.replace(/^\/(save|add)\s+/i, ''));
    } else if (queryText.toLowerCase().startsWith("/log ")) {
      explicitAction = "log";
      queryText = sanitizeFoodQuery(queryText.replace(/^\/log\s+/i, ''));
    }

    let pantry;
    try {
      pantry = await getPantryCatalog({ throwOnFailure: true });
    } catch (pantryErr) {
      console.error("Pantry Load Integrity Guard triggered:", pantryErr.message);
      await sendTelegramMessage(
        chatId,
        `⚠️ <b>Pantry sheet could not be loaded</b> (${pantryErr.message}).\nSkipping AI fallback so your saved pantry items aren't misestimated — please try again in a moment.`,
        messageId
      );
      return res.status(200).send("OK");
    }

    // Check if user is replying to a pending pantry disambiguation prompt (e.g. "3" or item name)
    let forcedPantryItem = null;
    const pendingDisambig =
      getPendingDisambiguation(chatId) ||
      parseDisambiguationFromReplyText(msg.reply_to_message?.text, pantry);

    if (pendingDisambig) {
      const resolution = resolvePendingDisambiguation(queryText, pendingDisambig);
      clearPendingDisambiguation(chatId);
      if (resolution.resolved && resolution.chosenItem) {
        forcedPantryItem = resolution.chosenItem;
        if (!explicitAction && resolution.explicitAction) {
          explicitAction = resolution.explicitAction;
        }
        const chosenName = `${forcedPantryItem.brand && forcedPantryItem.brand !== 'Whole Food' ? forcedPantryItem.brand + ' ' : ''}${forcedPantryItem.itemName}`.trim();
        queryText = `${resolution.preservedPortion} ${chosenName}`.trim();
        console.log('[PantryRouter] Resolved pending disambiguation:', JSON.stringify({
          selectionMethod: resolution.selectionMethod,
          preservedPortion: resolution.preservedPortion,
          chosenName
        }));
      }
    } else if (/^\d+$/.test(queryText)) {
      await sendTelegramMessage(
        chatId,
        `⚠️ <b>No active selection found</b> for <code>${queryText}</code> (the bot may have restarted).\nPlease tap one of the buttons on the previous message or re-send the food with its name (e.g. <code>50g MYFITNESS Peanut Butter</code>).`,
        messageId
      );
      return res.status(200).send("OK");
    }

    const analyzed = await analyzeFoodInput(queryText, pantry, { forcedPantryItem });

    if (analyzed.pantryError) {
      await sendTelegramMessage(
        chatId,
        `⚠️ <b>Pantry sheet could not be loaded</b> (${analyzed.reason}).\nSkipping AI fallback — please try again in a moment.`,
        messageId
      );
      return res.status(200).send("OK");
    }

    if (analyzed.ambiguous && Array.isArray(analyzed.candidates) && analyzed.candidates.length > 0) {
      const uniqueCandidates = deduplicateCandidates(analyzed.candidates).slice(0, 5);
      storePendingDisambiguation(chatId, {
        query: queryText,
        explicitAction,
        candidates: uniqueCandidates
      });

      const preservedPortion = extractPortionPrefix(queryText, '1 serving');
      const encodedPortion = encodeURIComponent(preservedPortion).slice(0, 24);

      const optionsText = uniqueCandidates
        .map((c, idx) => {
          const fullName = `${c.brand && c.brand !== 'Whole Food' ? c.brand + ' ' : ''}${c.itemName}`.trim();
          return `${idx + 1}. <b>${fullName}</b> (${c.servingUnit || '1 serving'} • ${c.protein || 0}g P • ${c.calories || 0} kcal)`;
        })
        .join('\n');

      const disambigButtons = uniqueCandidates.map((c, idx) => {
        const pantryIdx = pantry.indexOf(c);
        const fullName = `${c.brand && c.brand !== 'Whole Food' ? c.brand + ' ' : ''}${c.itemName}`.trim();
        return [{
          text: `${idx + 1}. ${fullName.slice(0, 36)}`,
          callback_data: `pick_disambig:${pantryIdx >= 0 ? pantryIdx : idx}:${encodedPortion}`.slice(0, 64)
        }];
      });

      await sendTelegramMessage(
        chatId,
        `🤔 <b>Multiple Pantry Matches Found</b> for <i>"${queryText}"</i>:\n\n${optionsText}\n\nTap a button below, or swipe-reply with a number (e.g. <code>1</code>) or the item name.`,
        messageId,
        { inline_keyboard: disambigButtons }
      );
      return res.status(200).send("OK");
    }

    // Format vitals summary string
    const vitalsList = [];
    if (analyzed.vitalNutrients && typeof analyzed.vitalNutrients === "object") {
      for (const [k, v] of Object.entries(analyzed.vitalNutrients)) {
        if (v && v !== "0" && v !== "0mg" && v !== 0) {
          vitalsList.push(`${k}: ${v}`);
        }
      }
    }
    const vitalsSummary = vitalsList.join(" | ");
    analyzed.vitalsSummary = vitalsSummary;

    const compactPayload = {
      itemName: analyzed.itemName,
      brand: analyzed.brand,
      quantity: analyzed.quantity,
      servingUnit: analyzed.servingUnit,
      pantryServingUnit: analyzed.pantryServingUnit,
      calories: analyzed.calories || 0,
      protein: analyzed.protein || 0,
      carbs: analyzed.carbs || 0,
      fats: analyzed.fats || 0,
      sugar: analyzed.sugar || 0,
      fiber: analyzed.fiber || 0,
      matchedPantry: Boolean(analyzed.matchedPantry),
      vitalsSummary: vitalsSummary
    };

    // 1. If user used explicit "/save" shortcut -> Save to Pantry
    if (explicitAction === "pantry") {
      await saveItemToPantrySheet({
        ...compactPayload,
        servingUnit: compactPayload.pantryServingUnit || `${compactPayload.quantity} ${compactPayload.servingUnit}`
      });

      const card = `📦 <b>Saved to Your Brand Pantry Catalog!</b>\n\n` +
        `🍽️ <b>Food:</b> ${compactPayload.brand && compactPayload.brand !== 'Whole Food' ? compactPayload.brand + ' ' : ''}${compactPayload.itemName}\n` +
        `📏 <b>Serving:</b> ${compactPayload.pantryServingUnit || (compactPayload.quantity + ' ' + compactPayload.servingUnit)}\n` +
        `• 🥩 <b>${compactPayload.protein}g</b> Protein • 🍞 <b>${compactPayload.carbs}g</b> Carbs\n` +
        `• 🥑 <b>${compactPayload.fats}g</b> Fat • 🍬 <b>${compactPayload.sugar}g</b> Sugar\n` +
        `• 🔥 <b>${compactPayload.calories}</b> kcal\n` +
        (vitalsSummary ? `💊 <i>${vitalsSummary}</i>\n` : '') +
        `━━━━━━━━━━━━━━━━━━━\n` +
        `💡 <i>You can now log this anytime by texting:</i>\n` +
        `• <code>${compactPayload.quantity} ${compactPayload.servingUnit} ${compactPayload.itemName.toLowerCase()}</code>\n\n` +
        `🌐 View pantry on site: <a href="https://www.ravitejabitra.in/nutrition">ravitejabitra.in/nutrition</a>`;

      await sendTelegramMessage(chatId, card, messageId);
      return res.status(200).send("OK");
    }

    // 2. If user used explicit "/log" shortcut -> Log directly to today
    if (explicitAction === "log") {
      // Fetch running totals & dynamic targets BEFORE writing to avoid double-counting / race condition
      const { logs: todayLogs, targets: currentTargets } = await getTodayContext(dateStr);
      const totalP = todayLogs.reduce((sum, r) => sum + (Number(r["Protein"] || r.protein) || 0), 0) + (compactPayload.protein || 0);
      const totalCal = todayLogs.reduce((sum, r) => sum + (Number(r["Calories"] || r.calories) || 0), 0) + (compactPayload.calories || 0);
      const pTarget = currentTargets.protein || DAILY_TARGETS.protein;
      const calTarget = currentTargets.calories || DAILY_TARGETS.calories;
      const pPct = Math.min(100, Math.round((totalP / pTarget) * 100));

      await logFoodToDailySheet(compactPayload, dateStr, timeStr, queryText);

      let vitalsPreview = "";
      if (vitalsList.length > 0) {
        vitalsPreview = `💊 <b>Vitals:</b> <i>${vitalsSummary}</i>\n`;
      }

      const matchTag = compactPayload.matchedPantry
        ? `📦 <b>Pantry Match:</b> ${compactPayload.brand && compactPayload.brand !== 'Whole Food' ? compactPayload.brand + ' ' : ''}${compactPayload.itemName}\n`
        : `🤖 <b>AI Estimate</b> (Not in pantry)\n`;

      const receipt = `⚡ <b>Logged: ${compactPayload.quantity} ${compactPayload.servingUnit} ${compactPayload.brand && compactPayload.brand !== 'Whole Food' ? compactPayload.brand + ' ' : ''}${compactPayload.itemName}</b>\n` +
        matchTag + `\n` +
        `• 🥩 +<b>${compactPayload.protein}g</b> Protein • 🍞 +${compactPayload.carbs}g Carbs\n` +
        `• 🥑 +${compactPayload.fats}g Fat • 🍬 +${compactPayload.sugar}g Sugar • 🌾 +${compactPayload.fiber}g Fiber\n` +
        `• 🔥 +<b>${compactPayload.calories}</b> kcal\n` +
        vitalsPreview +
        `━━━━━━━━━━━━━━━━━━━\n` +
        `📈 <b>Today's Fuel:</b> <b>${Math.round(totalP)}g</b> / ${pTarget}g Protein (${pPct}%)\n` +
        `🔥 <b>Total Calories:</b> ${Math.round(totalCal)} / ${calTarget} kcal\n\n` +
        `👉 View on site: <a href="https://www.ravitejabitra.in/nutrition">ravitejabitra.in/nutrition</a>`;

      const shortEditName = encodeURIComponent((compactPayload.itemName || "item").slice(0, 12));
      const shortDelName = encodeURIComponent((compactPayload.itemName || "item").slice(0, 15));
      const replyMarkup = {
        inline_keyboard: [
          [
            { text: `✏️ Adjust Macros / Portions`, callback_data: `pick_edit:${shortEditName}` },
            { text: `🗑️ Delete`, callback_data: `del:${shortDelName}` }
          ]
        ]
      };

      await sendTelegramMessage(chatId, receipt, messageId, replyMarkup);
      return res.status(200).send("OK");
    }

    // 3. DEFAULT: Interactive Choice Menu with Log Food, Save to Pantry, Edit Already Logged Food
    const shortToken = storePendingFood(compactPayload);

    let vitalsPreview = "";
    if (vitalsList.length > 0) {
      vitalsPreview = `💊 <b>Vitals:</b> <i>${vitalsSummary}</i>\n`;
    }

    const matchTag = compactPayload.matchedPantry
      ? `📦 <b>Pantry Match:</b> ${compactPayload.brand && compactPayload.brand !== 'Whole Food' ? compactPayload.brand + ' ' : ''}${compactPayload.itemName}\n`
      : `🤖 <b>AI Estimate</b> (Not in pantry)\n`;

    const previewMsg = `🍽️ <b>Nutrition Analysis:</b>\n` +
      `<b>${compactPayload.quantity} ${compactPayload.servingUnit} ${compactPayload.brand && compactPayload.brand !== 'Whole Food' ? compactPayload.brand + ' ' : ''}${compactPayload.itemName}</b>\n` +
      matchTag + `\n` +
      `• 🥩 <b>Protein:</b> <b>${compactPayload.protein}g</b> • 🍞 <b>Carbs:</b> ${compactPayload.carbs}g\n` +
      `• 🥑 <b>Fats:</b> ${compactPayload.fats}g • 🍬 <b>Sugar:</b> ${compactPayload.sugar}g • 🌾 <b>Fiber:</b> ${compactPayload.fiber}g\n` +
      `• 🔥 <b>Calories:</b> <b>${compactPayload.calories} kcal</b>\n` +
      vitalsPreview +
      `━━━━━━━━━━━━━━━━━━━\n` +
      `<i>What would you like to do with this food?</i>`;

    const replyMarkup = {
      inline_keyboard: [
        [
          { text: "⚡ Log to Today's Fuel", callback_data: `log:${shortToken}` }
        ],
        [
          { text: "📦 Save to Pantry Database", callback_data: `pantry:${shortToken}` }
        ],
        [
          { text: "✏️ Edit Already Logged Food", callback_data: "menu_edit" }
        ]
      ]
    };

    await sendTelegramMessage(chatId, previewMsg, messageId, replyMarkup);
    return res.status(200).send("OK");

  } catch (err) {
    console.error("Error analyzing food text:", err);
    const friendlyErr = formatUserFriendlyError(err);
    await sendTelegramMessage(
      chatId,
      `⚠️ <b>Could not analyze entry</b>: ${friendlyErr}\nTry texting e.g. <code>100g sweet potato</code> or <code>1 scoop protein</code>`,
      messageId
    );
    return res.status(200).send("OK");
  }
}
