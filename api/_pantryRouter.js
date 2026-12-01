// ════════════════════════════════════════════════════════════════════
// ── PANTRY-FIRST 3-TIER ROUTER (TIER 1 CODE + TIER 2 LLM DISAMBIG) ─
// ════════════════════════════════════════════════════════════════════

export const CONFLICT_GROUPS = [
  {
    name: 'cuts',
    tokens: ['breast', 'thigh', 'wing', 'wings', 'drumstick', 'drumsticks', 'leg', 'legs', 'liver', 'whole']
  },
  {
    name: 'bone_skin',
    tokens: ['boneless', 'bonein', 'skinless', 'skinon', 'withbone', 'withskin']
  },
  {
    name: 'protein_variants',
    tokens: ['perform', 'impact', 'isolate', 'concentrate', 'hydrolyzed', 'blend', 'casein']
  },
  {
    name: 'state',
    tokens: ['raw', 'cooked', 'boiled', 'fried', 'grilled', 'roasted', 'steamed']
  }
];

export const GENERIC_BASE_TOKENS = new Set([
  'protein', 'whey', 'chicken', 'oats', 'egg', 'eggs', 'rice', 'dal',
  'butter', 'peanut', 'milk', 'bread', 'oil', 'powder', 'powdered',
  'high', 'low', 'free', 'nutrition', 'supplement', 'food', 'item'
]);

export const PORTION_STOPWORDS = new Set([
  'g', 'gm', 'gms', 'gram', 'grams', 'kg', 'kgs', 'ml', 'l', 'ltr', 'ltrs',
  'liter', 'liters', 'scoop', 'scoops', 'tbsp', 'tsp', 'piece', 'pieces',
  'pc', 'pcs', 'serving', 'servings', 'cup', 'cups', 'plate', 'plates',
  'bowl', 'bowls', 'glass', 'glasses', 'pack', 'packet', 'bottle', 'bar',
  'slice', 'slices', 'oz', 'lb', 'lbs',
  'of', 'in', 'with', 'and', 'the', 'a', 'an', 'for', 'to', 'my', 'some'
]);

const BRAND_TYPO_MAP = {
  nacpro: 'nakpro',
  nakproo: 'nakpro',
  pintolla: 'pintola',
  amool: 'amul'
};

const QUANTITY_UNIT_REGEX = /^\d+(?:\.\d+)?(?:g|gm|gms|gram|grams|kg|kgs|ml|l|ltr|ltrs|liter|liters|scoop|scoops|tbsp|tsp|pc|pcs|piece|pieces|serving|servings|cup|cups|oz|lb|lbs)?$/i;

export function levenshtein(a, b) {
  if (a === b) return 0;
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;

  const dp = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));
  for (let i = 0; i <= m; i++) dp[i][0] = i;
  for (let j = 0; j <= n; j++) dp[0][j] = j;

  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      dp[i][j] = Math.min(
        dp[i - 1][j] + 1,
        dp[i][j - 1] + 1,
        dp[i - 1][j - 1] + cost
      );
    }
  }
  return dp[m][n];
}

export function tokensMatch(a, b) {
  if (a === b) return { match: true, exact: true };
  if (a.length >= 4 && b.length >= 4 && Math.abs(a.length - b.length) <= 1) {
    if (levenshtein(a, b) <= 1) return { match: true, exact: false };
  }
  return { match: false, exact: false };
}

export function normalizeTokens(str) {
  if (!str) return [];
  const prepped = String(str)
    .toLowerCase()
    .replace(/\bbone[\s-]*in\b/g, 'bonein')
    .replace(/\bwith[\s-]*bones?\b/g, 'bonein')
    .replace(/\bskin[\s-]*on\b/g, 'skinon')
    .replace(/\bwith[\s-]*skin\b/g, 'skinon')
    .replace(/[^a-z0-9\s]/g, ' ');

  return prepped
    .split(/\s+/)
    .map(t => t.trim())
    .filter(t => t && !QUANTITY_UNIT_REGEX.test(t) && !PORTION_STOPWORDS.has(t))
    .map(t => BRAND_TYPO_MAP[t] || t);
}

/**
 * Collapses adjacent voice-typo bigrams (e.g. ["nac", "pro"] -> ["nakpro"])
 * if the concatenated string matches a known pantry token (exact or Levenshtein <= 1 for len >= 5).
 */
export function collapseVoiceTypoBigrams(userTokens, knownPantryTokens) {
  if (!userTokens || userTokens.length < 2) return userTokens;
  const knownArr = Array.from(knownPantryTokens).filter(t => t.length >= 5);
  const out = [];
  let i = 0;

  while (i < userTokens.length) {
    if (i + 1 < userTokens.length) {
      const joined = userTokens[i] + userTokens[i + 1];
      if (BRAND_TYPO_MAP[joined]) {
        out.push(BRAND_TYPO_MAP[joined]);
        i += 2;
        continue;
      }
      const fuzzyKnown = knownArr.find(kt => kt === joined || (Math.abs(kt.length - joined.length) <= 1 && levenshtein(kt, joined) <= 1));
      if (fuzzyKnown) {
        out.push(fuzzyKnown);
        i += 2;
        continue;
      }
    }
    out.push(userTokens[i]);
    i += 1;
  }

  return out;
}

export function hasConflict(userTokens, candidateTokens) {
  const uSet = new Set(userTokens);
  const cSet = new Set(candidateTokens);

  for (const group of CONFLICT_GROUPS) {
    const userInGroup = group.tokens.filter(t => uSet.has(t));
    const candInGroup = group.tokens.filter(t => cSet.has(t));

    if (userInGroup.length > 0 && candInGroup.length > 0) {
      const overlap = userInGroup.some(t => candInGroup.includes(t));
      if (!overlap) {
        return {
          conflict: true,
          reason: `Conflict in ${group.name}: user [${userInGroup.join(', ')}] vs candidate [${candInGroup.join(', ')}]`
        };
      }
    }

    if (group.name === 'bone_skin') {
      if (uSet.has('skinless') && cSet.has('boneless') && !uSet.has('boneless')) {
        return { conflict: true, reason: 'skinless query cannot match boneless candidate' };
      }
    }
  }

  return { conflict: false };
}

export function scorePantryCandidate(userTokens, candidate) {
  if (!userTokens || userTokens.length === 0) {
    return { score: 0, coverage: 0, disqualified: true, reason: 'Empty query tokens' };
  }

  const candItemTokens = normalizeTokens(candidate.itemName);
  const candBrandTokens = normalizeTokens(candidate.brand);
  const candAliasTokens = normalizeTokens(candidate.aliases);
  const allCandTokens = Array.from(new Set([...candItemTokens, ...candBrandTokens, ...candAliasTokens]));

  const conflictCheck = hasConflict(userTokens, allCandTokens);
  if (conflictCheck.conflict) {
    return { score: 0, coverage: 0, disqualified: true, reason: conflictCheck.reason };
  }

  let matchedUserCount = 0;
  let matchedBrandCount = 0;
  let matchedDistinctiveCount = 0;
  const userDistinctiveTokens = userTokens.filter(t => !GENERIC_BASE_TOKENS.has(t));

  for (const ut of userTokens) {
    const isMatched = allCandTokens.some(ct => tokensMatch(ut, ct).match);
    if (isMatched) {
      matchedUserCount++;
      if (candBrandTokens.some(bt => tokensMatch(ut, bt).match)) {
        matchedBrandCount++;
      }
      if (!GENERIC_BASE_TOKENS.has(ut)) {
        matchedDistinctiveCount++;
      }
    }
  }

  if (matchedUserCount === 0) {
    return { score: 0, coverage: 0, disqualified: true, reason: 'No matching tokens' };
  }

  const coverage = matchedUserCount / userTokens.length;
  const distinctiveCoverage = userDistinctiveTokens.length > 0
    ? matchedDistinctiveCount / userDistinctiveTokens.length
    : coverage;

  const candDistinctiveTokens = allCandTokens.filter(t => !GENERIC_BASE_TOKENS.has(t));
  let matchedCandDistinctive = 0;
  for (const ct of candDistinctiveTokens) {
    if (userTokens.some(ut => tokensMatch(ut, ct).match)) {
      matchedCandDistinctive++;
    }
  }
  const candSpecificity = candDistinctiveTokens.length > 0
    ? matchedCandDistinctive / candDistinctiveTokens.length
    : 0;

  // Normalized score in [0, 1]
  const score = Number((
    (0.60 * coverage) +
    (0.25 * distinctiveCoverage) +
    (0.15 * candSpecificity)
  ).toFixed(4));

  return {
    score,
    coverage: Number(coverage.toFixed(4)),
    distinctiveCoverage: Number(distinctiveCoverage.toFixed(4)),
    matchedUserCount,
    matchedBrandCount,
    matchedDistinctiveCount,
    disqualified: false,
    reason: `coverage=${(coverage * 100).toFixed(0)}%, dist=${matchedDistinctiveCount}/${userDistinctiveTokens.length}`
  };
}

/**
 * Tier 1: Deterministic Token & Alias Matcher
 */
export function runTier1Match(userQuery, pantryCatalog) {
  if (!Array.isArray(pantryCatalog) || pantryCatalog.length === 0) {
    return { status: 'NO_CATALOG', normalizedQuery: '', scoredTop2: [], reason: 'Empty pantry catalog' };
  }

  // Collect all known pantry tokens for bigram voice-typo collapsing
  const knownTokens = new Set();
  for (const item of pantryCatalog) {
    for (const t of normalizeTokens(`${item.brand || ''} ${item.itemName || ''} ${item.aliases || ''}`)) {
      knownTokens.add(t);
    }
  }

  const rawTokens = normalizeTokens(userQuery);
  const userTokens = collapseVoiceTypoBigrams(rawTokens, knownTokens);
  const normalizedQuery = userTokens.join(' ');

  if (userTokens.length === 0) {
    return { status: 'NO_MATCH', normalizedQuery, scoredTop2: [], reason: 'No meaningful tokens in query' };
  }

  const scored = pantryCatalog.map((item, idx) => {
    const res = scorePantryCandidate(userTokens, item);
    return { id: idx, item, ...res };
  });

  const valid = scored
    .filter(s => !s.disqualified && s.score > 0)
    .sort((a, b) => b.score - a.score);

  const top1 = valid[0] || null;
  const top2 = valid[1] || null;
  const scoredTop2 = valid.slice(0, 2).map(s => ({
    id: s.id,
    name: `${s.item.brand ? s.item.brand + ' ' : ''}${s.item.itemName}`.trim(),
    score: s.score,
    coverage: s.coverage
  }));

  if (!top1) {
    return {
      status: 'NO_MATCH',
      normalizedQuery,
      scoredTop2: [],
      reason: 'All candidates disqualified or zero overlap'
    };
  }

  // Multi-Model Ambiguity Guard:
  // If multiple non-disqualified candidates share a matched brand, and the user query has
  // NO model-distinguishing token (only brand + generic tokens), do NOT auto-match in Tier 1.
  const queryHasModelToken = userTokens.some(ut => {
    if (GENERIC_BASE_TOKENS.has(ut)) return false;
    // Check if ut is purely a brand token across the matching candidates
    const isBrandEverywhere = valid.slice(0, 3).some(v => {
      const bTokens = normalizeTokens(v.item.brand);
      return bTokens.some(bt => tokensMatch(ut, bt).match);
    });
    return !isBrandEverywhere;
  });

  if (valid.length >= 2 && !queryHasModelToken && top1.matchedBrandCount > 0 && top2 && top2.matchedBrandCount > 0) {
    return {
      status: 'NEEDS_TIER_2',
      normalizedQuery,
      scoredTop2,
      reason: 'Multiple models share brand with no distinguishing model token in query'
    };
  }

  // Rule A: Unique Brand + Base Food rule (e.g. "Pintola Oats" -> "Pintola High Protein Oats")
  const brandAndBaseItems = valid.filter(v => {
    const hasBrandMatch = v.matchedBrandCount > 0 || userTokens.some(ut => normalizeTokens(v.item.itemName)[0] === ut);
    const baseTokensInQuery = userTokens.filter(ut => GENERIC_BASE_TOKENS.has(ut) && !['high', 'low', 'free', 'protein'].includes(ut));
    const matchesBase = baseTokensInQuery.length > 0 && baseTokensInQuery.some(bt =>
      normalizeTokens(`${v.item.itemName} ${v.item.aliases || ''}`).some(ct => tokensMatch(bt, ct).match)
    );
    return hasBrandMatch && matchesBase;
  });

  if (brandAndBaseItems.length === 1 && brandAndBaseItems[0].id === top1.id && top1.matchedDistinctiveCount >= 1) {
    return {
      status: 'MATCH',
      matchedItem: top1.item,
      matchedId: top1.id,
      normalizedQuery,
      scoredTop2,
      reason: `Unique brand + base food match (${top1.reason})`
    };
  }

  // Rule B: >= 80% user-token coverage AND clearly ahead of 2nd-best (score gap >= 0.25)
  const scoreGap = top2 ? Number((top1.score - top2.score).toFixed(4)) : top1.score;
  if (top1.coverage >= 0.80 && scoreGap >= 0.25) {
    return {
      status: 'MATCH',
      matchedItem: top1.item,
      matchedId: top1.id,
      normalizedQuery,
      scoredTop2,
      reason: `High coverage (${(top1.coverage * 100).toFixed(0)}%) & clear gap (${scoreGap})`
    };
  }

  return {
    status: 'NEEDS_TIER_2',
    normalizedQuery,
    scoredTop2,
    reason: `No decisive Tier 1 winner (top1=${top1.score}, gap=${scoreGap})`
  };
}

/**
 * Tier 2: Strict Pantry-Only LLM Matcher (Disambiguation Layer)
 */
export async function runTier2LLMMatch(userQuery, pantryCatalog, callGeminiFn) {
  const compactList = pantryCatalog.map((item, idx) => ({
    id: idx,
    itemName: item.itemName,
    brand: item.brand || '',
    aliases: item.aliases || ''
  }));

  const prompt = `You are a strict Pantry Catalog Disambiguation Router.
CRITICAL RULES:
1. You are STRICTLY FORBIDDEN from estimating nutrition or calories.
2. Your ONLY job is to decide whether the user's food query refers to an existing item in the Pantry Catalog below.
3. If the user omits or adds a descriptive modifier word (e.g. "Pintola Oats" vs "Pintola High Protein Oats") and there is ONLY ONE matching product in the pantry, return status "MATCH" with that item's id.
4. If the user's input matches a brand with MULTIPLE models in the pantry (e.g. "Nakpro" or "Nakpro Protein" when both "Nakpro Impact Whey" and "Nakpro Perform Protein Concentrate" exist) WITHOUT specifying which model, return status "AMBIGUOUS" with all matching candidate_ids.
5. Handle voice-to-text typos (e.g. "NAC Pro" = "Nakpro", "lactose free" = "lactose-free").
6. Respect cuts/preparations: if the user specifies a cut or preparation that conflicts with a pantry item (e.g. "chicken skinless" bone-in vs "chicken thigh boneless"), do NOT force-match it; return "NOT_IN_PANTRY".
7. Only return "NOT_IN_PANTRY" if the food genuinely does not exist in the pantry list.

User query: "${userQuery}"

Pantry Catalog:
${JSON.stringify(compactList)}

Return ONLY raw valid JSON matching this exact schema:
{
  "status": "MATCH" | "AMBIGUOUS" | "NOT_IN_PANTRY",
  "matched_id": number | null,
  "candidate_ids": number[],
  "reason": string
}`;

  const rawText = await callGeminiFn([{ parts: [{ text: prompt }] }], {
    temperature: 0,
    responseMimeType: 'application/json'
  });

  const cleaned = String(rawText).trim().replace(/^```json\s*/i, '').replace(/```\s*$/, '').trim();
  const parsed = JSON.parse(cleaned);
  return {
    status: parsed.status || 'NOT_IN_PANTRY',
    matched_id: typeof parsed.matched_id === 'number' ? parsed.matched_id : null,
    candidate_ids: Array.isArray(parsed.candidate_ids) ? parsed.candidate_ids.filter(id => typeof id === 'number') : [],
    reason: parsed.reason || 'Tier 2 LLM decision'
  };
}

/**
 * Full 3-Tier Pantry-First Router with Diagnostic Logging
 */
export async function routePantryLookup(userQuery, pantryCatalog, callGeminiFn, logger = console.log) {
  const pantryCount = Array.isArray(pantryCatalog) ? pantryCatalog.length : 0;

  // Guard: Never silently fall back if pantry failed to load
  if (pantryCount === 0) {
    const diag = {
      pantry_count: 0,
      normalized_query: normalizeTokens(userQuery).join(' '),
      tier_used: 'PANTRY_LOAD_ERROR',
      top2: [],
      reason: 'Pantry catalog is empty or failed to load'
    };
    logger('[PantryRouter]', JSON.stringify(diag));
    return { status: 'PANTRY_ERROR', diag };
  }

  // Tier 1: Deterministic Code Matcher
  const t1 = runTier1Match(userQuery, pantryCatalog);
  if (t1.status === 'MATCH') {
    const diag = {
      pantry_count: pantryCount,
      normalized_query: t1.normalizedQuery,
      tier_used: 'TIER_1_CODE',
      top2: t1.scoredTop2,
      reason: t1.reason
    };
    logger('[PantryRouter]', JSON.stringify(diag));
    return {
      status: 'MATCH',
      matchedItem: t1.matchedItem,
      matchedId: t1.matchedId,
      diag
    };
  }

  // Tier 2: Strict Pantry-Only LLM Disambiguation
  const t2 = await runTier2LLMMatch(userQuery, pantryCatalog, callGeminiFn);

  if (t2.status === 'MATCH' && t2.matched_id !== null && pantryCatalog[t2.matched_id]) {
    const diag = {
      pantry_count: pantryCount,
      normalized_query: t1.normalizedQuery,
      tier_used: 'TIER_2_LLM_MATCH',
      top2: t1.scoredTop2,
      reason: t2.reason
    };
    logger('[PantryRouter]', JSON.stringify(diag));
    return {
      status: 'MATCH',
      matchedItem: pantryCatalog[t2.matched_id],
      matchedId: t2.matched_id,
      diag
    };
  }

  if (t2.status === 'AMBIGUOUS' && t2.candidate_ids.length > 0) {
    const candidates = t2.candidate_ids
      .map(id => pantryCatalog[id])
      .filter(Boolean);
    const diag = {
      pantry_count: pantryCount,
      normalized_query: t1.normalizedQuery,
      tier_used: 'TIER_2_AMBIGUOUS',
      top2: t1.scoredTop2,
      reason: t2.reason
    };
    logger('[PantryRouter]', JSON.stringify(diag));
    return {
      status: 'AMBIGUOUS',
      candidates,
      diag
    };
  }

  // Tier 3: Confirmed NOT_IN_PANTRY -> AI Fallback allowed
  const diag = {
    pantry_count: pantryCount,
    normalized_query: t1.normalizedQuery,
    tier_used: 'TIER_3_AI_FALLBACK',
    top2: t1.scoredTop2,
    reason: t2.reason || t1.reason
  };
  logger('[PantryRouter]', JSON.stringify(diag));
  return {
    status: 'NOT_IN_PANTRY',
    diag
  };
}
