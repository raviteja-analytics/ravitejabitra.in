const GOOGLE_SCRIPT_URL = process.env.WATER_APPS_SCRIPT_URL || process.env.GOOGLE_SCRIPT_URL;

let _cache = null;
let _cacheTime = 0;

function parsePantryRows(rawPantry) {
  if (!Array.isArray(rawPantry) || rawPantry.length === 0) return [];
  const result = [];
  const keys = Object.keys(rawPantry[0]);
  const isCustomHeader = !keys.includes('Item Name') && !keys.includes('itemName');

  if (isCustomHeader) {
    const vitalsMatch0 = (keys[10] || '').match(/\[Vitals:\s*(.*?)\]/i);
    result.push({
      itemName: keys[0] || 'Item',
      brand: keys[1] || '',
      servingUnit: keys[2] || '1 serving',
      servingWeight: keys[3] || '',
      calories: Number(keys[4]) || 0,
      protein: Number(keys[5]) || 0,
      carbs: Number(keys[6]) || 0,
      fats: Number(keys[7]) || 0,
      fiber: Number(keys[8]) || 0,
      sugar: Number(keys[9]) || 0,
      vitals: vitalsMatch0 ? vitalsMatch0[1] : '',
      aliases: (keys[10] || '').replace(/\[Vitals:\s*.*?\]/i, '').trim()
    });

    rawPantry.forEach((row) => {
      const vals = Object.values(row);
      const rawAliases = String(vals[10] || '');
      const vitalsMatch = rawAliases.match(/\[Vitals:\s*(.*?)\]/i);
      result.push({
        itemName: String(vals[0] || 'Item'),
        brand: String(vals[1] || ''),
        servingUnit: String(vals[2] || '1 serving'),
        servingWeight: String(vals[3] || ''),
        calories: Number(vals[4]) || 0,
        protein: Number(vals[5]) || 0,
        carbs: Number(vals[6]) || 0,
        fats: Number(vals[7]) || 0,
        fiber: Number(vals[8]) || 0,
        sugar: Number(vals[9]) || 0,
        vitals: vitalsMatch ? vitalsMatch[1] : '',
        aliases: rawAliases.replace(/\[Vitals:\s*.*?\]/i, '').trim()
      });
    });
  } else {
    rawPantry.forEach((item) => {
      const rawAliases = item['Aliases'] || item.aliases || '';
      const match = rawAliases.match(/\[Vitals:\s*(.*?)\]/i);
      result.push({
        itemName: item['Item Name'] || item.itemName || 'Item',
        brand: item['Brand'] || item.brand || '',
        servingUnit: item['Serving Unit'] || item.servingUnit || '1 serving',
        servingWeight: item['Serving Weight (g/ml)'] || item.servingWeight || '',
        calories: Number(item['Calories (kcal)'] || item.calories) || 0,
        protein: Number(item['Protein (g)'] || item.protein) || 0,
        carbs: Number(item['Carbs (g)'] || item.carbs) || 0,
        fats: Number(item['Fats (g)'] || item.fats) || 0,
        fiber: Number(item['Fiber (g)'] || item.fiber) || 0,
        sugar: Number(item['Sugar (g)'] || item.sugar) || 0,
        vitals: match ? match[1] : '',
        aliases: rawAliases.replace(/\[Vitals:\s*.*?\]/i, '').trim()
      });
    });
  }
  return result;
}

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' });

  if (!GOOGLE_SCRIPT_URL) {
    return res.status(500).json({ error: 'GOOGLE_SCRIPT_URL not configured' });
  }

  try {
    const now = Date.now();
    if (_cache && _cache.length > 0 && now - _cacheTime < 15 * 60 * 1000) {
      res.setHeader('Cache-Control', 's-maxage=300, stale-while-revalidate=600');
      return res.status(200).json({ items: _cache, cached: true });
    }

    const r = await fetch(`${GOOGLE_SCRIPT_URL}?sheet=catalog`, {
      signal: AbortSignal.timeout(7000)
    });
    if (!r.ok) throw new Error(`Pantry sheet HTTP ${r.status}`);
    const raw = await r.json();
    const items = parsePantryRows(raw);
    _cache = items;
    _cacheTime = now;

    res.setHeader('Cache-Control', 's-maxage=300, stale-while-revalidate=600');
    return res.status(200).json({ items, cached: false });
  } catch (err) {
    if (_cache && _cache.length > 0) {
      return res.status(200).json({ items: _cache, stale: true });
    }
    return res.status(502).json({ error: err.message });
  }
}
