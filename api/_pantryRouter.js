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

export const EXPLICIT_VARIETY_TOKENS = new Set([
  'basmati', 'biryani', 'brown', 'jasmine', 'sona', 'masoori', 'jeera',
  'pulao', 'red', 'black', 'wild', 'arborio', 'sticky', 'parboiled', 'sella'
]);

export const GENERIC_BASE_TOKENS = new Set([
  'protein', 'whey', 'chicken', 'oats', 'egg', 'eggs', 'rice', 'dal',
  'butter', 'peanut', 'milk', 'bread', 'oil', 'powder', 'powdered',
  'high', 'low', 'free', 'nutrition', 'supplement', 'food', 'item'
]);

export const PORTION_STOPWORDS = new Set([
  'g', 'gm', 'gms', 'gram', 'grams', 'kg', 'kgs', 'ml', 'l', 'ltr', 'ltrs',
  'liter', 'liters', 'litre', 'litres', 'scoop', 'scoops', 'tbsp', 'tsp',
  'tablespoon', 'tablespoons', 'teaspoon', 'teaspoons', 'piece', 'pieces',
  'pc', 'pcs', 'serving', 'servings', 'cup', 'cups', 'plate', 'plates',
  'bowl', 'bowls', 'glass', 'glasses', 'pack', 'packet', 'bottle', 'bar',
  'slice', 'slices', 'oz', 'ounce', 'ounces', 'lb', 'lbs', 'pound', 'pounds',
  'half', 'quarter', 'pinch', 'handful', 'drop', 'drops',
  'of', 'in', 'with', 'and', 'the', 'a', 'an', 'for', 'to', 'my', 'some'
]);

const BRAND_TYPO_MAP = {
  nacpro: 'nakpro',
  nakproo: 'nakpro',
  pintolla: 'pintola',
  amool: 'amul'
};

const QUANTITY_UNIT_REGEX = /^\d+(?:\/\d+|\.\d+)?(?:g|gm|gms|gram|grams|kg|kgs|ml|l|ltr|ltrs|liter|liters|litre|litres|scoop|scoops|tbsp|tsp|tablespoon|tablespoons|teaspoon|teaspoons|pc|pcs|piece|pieces|serving|servings|cup|cups|oz|ounce|ounces|lb|lbs|pound|pounds)?$/i;

/**
 * Input hygiene: strips duplicate consecutive lines and lone "." / punctuation-only lines.
 */
export function sanitizeFoodQuery(rawText) {
  if (!rawText) return '';
  const lines = String(rawText).split(/\r?\n/);
  const cleanedLines = [];
  let prevLower = null;

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    if (/^[.\s,•\-–—]+$/.test(trimmed)) continue;
    const lower = trimmed.toLowerCase();
    if (lower === prevLower) continue;
    cleanedLines.push(trimmed);
    prevLower = lower;
  }

  return cleanedLines.join(' ').replace(/\s+/g, ' ').trim();
}

/**
 * Extracts leading or embedded portion/quantity (e.g. "1 scoop", "250g", "2 pcs")
 * from a food query so disambiguation replies preserve the user's original portion.
 */
export function extractPortionPrefix(queryText, fallbackPortion = '1 serving') {
  if (!queryText) return fallbackPortion;
  const cleaned = sanitizeFoodQuery(queryText);
  const match = cleaned.match(
    /^(\d+(?:\/\d+|\.\d+)?\s*(?:g|gm|gms|gram|grams|kg|kgs|ml|l|ltr|ltrs|liter|liters|litre|litres|scoop|scoops|tbsp|tsp|tablespoon|tablespoons|teaspoon|teaspoons|piece|pieces|pc|pcs|serving|servings|cup|cups|plate|plates|bowl|bowls|glass|glasses|pack|packet|bottle|bar|slice|slices|oz|ounce|ounces|lb|lbs|pound|pounds)?)\b/i
  );
  if (match && match[1]) {
    return match[1].trim();
  }
  return fallbackPortion;
}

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

  const tokens = prepped
    .split(/\s+/)
    .map(t => t.trim())
    .filter(t => t && !QUANTITY_UNIT_REGEX.test(t) && !PORTION_STOPWORDS.has(t))
    .map(t => BRAND_TYPO_MAP[t] || t);

  // Deduplicate consecutive identical tokens (e.g. "nakpro nakpro perform" -> "nakpro perform")
  const deduped = [];
  for (const t of tokens) {
    if (deduped.length === 0 || deduped[deduped.length - 1] !== t) {
      deduped.push(t);
    }
  }
  return deduped;
}

/**
 * Canonical key for a pantry item (deduplicates brand prefixes like "Nakpro Nutrition" / "Nakpro Nakpro").
 */
export function getCanonicalKey(item) {
  const combined = normalizeTokens(`${item.brand || ''} ${item.itemName || ''}`)
    .filter(t => t !== 'nutrition');
  return Array.from(new Set(combined)).sort().join(' ');
}

export function deduplicateCandidates(candidates) {
  if (!Array.isArray(candidates)) return [];
  const seen = new Set();
  const unique = [];
  for (const c of candidates) {
    const key = getCanonicalKey(c);
    if (!seen.has(key)) {
      seen.add(key);
      unique.push(c);
    }
  }
  return unique;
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

  // Explicit variety guard: e.g. "basmati rice" / "biryani basmati rice" must NOT collapse into generic "rice"
  for (const ut of uSet) {
    if (EXPLICIT_VARIETY_TOKENS.has(ut) && !cSet.has(ut)) {
      return {
        conflict: true,
        reason: `Explicit food variety "${ut}" not present in candidate`
      };
    }
  }

  return { conflict: false };
}

export function scorePantryCandidate(userTokens, candidate) {
  if (!userTokens || userTokens.length === 0) {
    return { score: 0, coverage: 0, disqualified: true, reason: 'Empty query tokens' };
  }

  const candItemTokens = normalizeTokens(candidate.itemName);
  const candBrandTokens = normalizeTokens(candidate.brand).filter(t => t !== 'nutrition');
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

  // Check if candidate has extra unmentioned distinctive variant tokens (e.g. "concentrate" when user typed "Nakpro Perform Whey Protein")
  const variantTokensSet = new Set(CONFLICT_GROUPS.flatMap(g => g.tokens));
  const extraVariantTokens = allCandTokens.filter(
    ct => variantTokensSet.has(ct) && !userTokens.some(ut => tokensMatch(ut, ct).match)
  );
  const exactVariantPenalty = extraVariantTokens.length > 0 && candSpecificity < 1
    ? Math.min(0.15, extraVariantTokens.length * 0.08)
    : 0;

  const score = Number(Math.max(0, (
    (0.60 * coverage) +
    (0.25 * distinctiveCoverage) +
    (0.15 * candSpecificity) -
    exactVariantPenalty
  )).toFixed(4));

  return {
    score,
    coverage: Number(coverage.toFixed(4)),
    distinctiveCoverage: Number(distinctiveCoverage.toFixed(4)),
    candSpecificity: Number(candSpecificity.toFixed(4)),
    matchedUserCount,
    matchedBrandCount,
    matchedDistinctiveCount,
    canonicalKey: getCanonicalKey(candidate),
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

  const sanitizedQuery = sanitizeFoodQuery(userQuery);

  // Collect all known pantry tokens for bigram voice-typo collapsing
  const knownTokens = new Set();
  for (const item of pantryCatalog) {
    for (const t of normalizeTokens(`${item.brand || ''} ${item.itemName || ''} ${item.aliases || ''}`)) {
      knownTokens.add(t);
    }
  }

  const rawTokens = normalizeTokens(sanitizedQuery);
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

  // Deduplicate near-identical canonical candidates when computing the true runner-up gap
  const distinctRunnerUp = valid.find(v => v.canonicalKey !== top1.canonicalKey) || null;
  const effectiveGap = distinctRunnerUp
    ? Number((top1.score - distinctRunnerUp.score).toFixed(4))
    : top1.score;

  // Rule B (Priority): Exact canonical match (100% coverage AND 100% candidate specificity)
  // e.g. "50g myfitness peanut butter" -> "MYFITNESS Peanut Butter" even if "MYFITNESS Dark Chocolate Peanut Butter" exists
  if (
    top1.coverage === 1 &&
    top1.candSpecificity === 1 &&
    (!distinctRunnerUp || distinctRunnerUp.coverage < 1 || distinctRunnerUp.candSpecificity < 1)
  ) {
    return {
      status: 'MATCH',
      matchedItem: top1.item,
      matchedId: top1.id,
      normalizedQuery,
      scoredTop2,
      reason: `Exact canonical match (${top1.reason})`
    };
  }

  // Multi-Model Ambiguity Guard:
  // If multiple distinct-canonical candidates share a matched brand, and the user query has
  // NO model-distinguishing token (only brand + generic tokens), do NOT auto-match in Tier 1.
  const distinctBrandCandidates = valid.filter(
    (v, idx, arr) => v.matchedBrandCount > 0 && arr.findIndex(x => x.canonicalKey === v.canonicalKey) === idx
  );
  const queryHasModelToken = userTokens.some(ut => {
    if (GENERIC_BASE_TOKENS.has(ut)) return false;
    const isBrandEverywhere = valid.slice(0, 3).some(v => {
      const bTokens = normalizeTokens(v.item.brand).filter(t => t !== 'nutrition');
      return bTokens.some(bt => tokensMatch(ut, bt).match);
    });
    return !isBrandEverywhere;
  });

  if (distinctBrandCandidates.length >= 2 && !queryHasModelToken && top1.matchedBrandCount > 0) {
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

  const uniqueBrandAndBase = deduplicateCandidates(brandAndBaseItems.map(b => b.item));
  if (uniqueBrandAndBase.length === 1 && brandAndBaseItems[0].canonicalKey === top1.canonicalKey && top1.matchedDistinctiveCount >= 1) {
    return {
      status: 'MATCH',
      matchedItem: top1.item,
      matchedId: top1.id,
      normalizedQuery,
      scoredTop2,
      reason: `Unique brand + base food match (${top1.reason})`
    };
  }

  // Rule C: >= 80% user-token coverage AND clearly ahead of distinct runner-up (gap >= 0.25)
  if (top1.coverage >= 0.80 && effectiveGap >= 0.25) {
    return {
      status: 'MATCH',
      matchedItem: top1.item,
      matchedId: top1.id,
      normalizedQuery,
      scoredTop2,
      reason: `High coverage (${(top1.coverage * 100).toFixed(0)}%) & clear gap (${effectiveGap})`
    };
  }

  return {
    status: 'NEEDS_TIER_2',
    normalizedQuery,
    scoredTop2,
    reason: `No decisive Tier 1 winner (top1=${top1.score}, gap=${effectiveGap})`
  };
}

/**
 * Resolves a user's reply to a pending disambiguation prompt:
 * - Standalone integer (1..N) -> selects that option & preserves original portion.
 * - Partial / case-insensitive item name -> selects matching option & preserves portion.
 */
export function resolvePendingDisambiguation(replyText, pendingState) {
  if (!pendingState || !Array.isArray(pendingState.candidates) || pendingState.candidates.length === 0) {
    return { resolved: false };
  }

  const cleanedReply = sanitizeFoodQuery(replyText);
  if (!cleanedReply) return { resolved: false };

  // 1. Standalone integer (1..N)
  if (/^\d+$/.test(cleanedReply)) {
    const idx = parseInt(cleanedReply, 10);
    if (idx >= 1 && idx <= pendingState.candidates.length) {
      const chosenItem = pendingState.candidates[idx - 1];
      const preservedPortion = extractPortionPrefix(pendingState.query, chosenItem.servingUnit || '1 serving');
      return {
        resolved: true,
        chosenItem,
        preservedPortion,
        explicitAction: pendingState.explicitAction || null,
        selectionMethod: 'numeric_index'
      };
    }
    return { resolved: false };
  }

  // 2. Partial or case-insensitive match against the listed candidate options
  const replyTokens = normalizeTokens(cleanedReply);
  if (replyTokens.length === 0) return { resolved: false };

  const scored = pendingState.candidates
    .map((cand, idx) => ({ idx, cand, ...scorePantryCandidate(replyTokens, cand) }))
    .filter(s => !s.disqualified && s.score > 0)
    .sort((a, b) => b.score - a.score);

  if (scored.length > 0) {
    const best = scored[0];
    const second = scored[1];
    const isClear = !second || best.canonicalKey === second.canonicalKey || (best.score - second.score >= 0.08);
    if (best.coverage >= 0.6 && isClear) {
      const replyHasPortion = /^\d+(?:\.\d+)?\b/.test(cleanedReply);
      const preservedPortion = replyHasPortion
        ? extractPortionPrefix(cleanedReply, best.cand.servingUnit || '1 serving')
        : extractPortionPrefix(pendingState.query, best.cand.servingUnit || '1 serving');

      return {
        resolved: true,
        chosenItem: best.cand,
        preservedPortion,
        explicitAction: pendingState.explicitAction || null,
        selectionMethod: 'candidate_name'
      };
    }
  }

  return { resolved: false };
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
3. If the user omits or adds a descriptive marketing word (e.g. "Pintola Oats" vs "Pintola High Protein Oats") and there is ONLY ONE matching product in the pantry, return status "MATCH" with that item's id.
4. NEVER collapse distinct food varieties or preparations into a generic pantry item (e.g. "basmati rice", "biryani basmati rice", "brown rice", "jeera rice" MUST NOT match generic "rice" or "white rice" unless the pantry item explicitly specifies that same variety). Return "NOT_IN_PANTRY" instead.
5. If the user's input matches a brand with MULTIPLE distinct models in the pantry (e.g. "Nakpro" or "Nakpro Protein" when both "Nakpro Impact Whey" and "Nakpro Perform Protein Concentrate" exist) WITHOUT specifying which model, return status "AMBIGUOUS" with the distinct candidate_ids.
6. Handle voice-to-text typos (e.g. "NAC Pro" = "Nakpro", "lactose free" = "lactose-free").
7. Respect cuts/preparations: if the user specifies a cut or preparation that conflicts with a pantry item (e.g. "chicken skinless" bone-in vs "chicken thigh boneless"), do NOT force-match it; return "NOT_IN_PANTRY".
8. Only return "NOT_IN_PANTRY" if the food genuinely does not exist in the pantry list.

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
  const cleanedQuery = sanitizeFoodQuery(userQuery);
  const pantryCount = Array.isArray(pantryCatalog) ? pantryCatalog.length : 0;

  if (pantryCount === 0) {
    const diag = {
      pantry_count: 0,
      normalized_query: normalizeTokens(cleanedQuery).join(' '),
      tier_used: 'PANTRY_LOAD_ERROR',
      top2: [],
      reason: 'Pantry catalog is empty or failed to load'
    };
    logger('[PantryRouter]', JSON.stringify(diag));
    return { status: 'PANTRY_ERROR', diag };
  }

  // Tier 1: Deterministic Code Matcher
  const t1 = runTier1Match(cleanedQuery, pantryCatalog);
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
  const t2 = await runTier2LLMMatch(cleanedQuery, pantryCatalog, callGeminiFn);

  if (t2.status === 'MATCH' && t2.matched_id !== null && pantryCatalog[t2.matched_id]) {
    const matchedItem = pantryCatalog[t2.matched_id];
    // Safety net: still enforce Tier 1 variety/cut conflict guardrails on Tier 2 LLM output
    const knownTokens = new Set();
    for (const item of pantryCatalog) {
      for (const t of normalizeTokens(`${item.brand || ''} ${item.itemName || ''} ${item.aliases || ''}`)) {
        knownTokens.add(t);
      }
    }
    const uTokens = collapseVoiceTypoBigrams(normalizeTokens(cleanedQuery), knownTokens);
    const cTokens = normalizeTokens(`${matchedItem.brand || ''} ${matchedItem.itemName || ''} ${matchedItem.aliases || ''}`);
    const conflictCheck = hasConflict(uTokens, cTokens);

    if (!conflictCheck.conflict) {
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
        matchedItem,
        matchedId: t2.matched_id,
        diag
      };
    }

    const diag = {
      pantry_count: pantryCount,
      normalized_query: t1.normalizedQuery,
      tier_used: 'TIER_3_AI_FALLBACK',
      top2: t1.scoredTop2,
      reason: `Tier 2 blocked by guardrail: ${conflictCheck.reason}`
    };
    logger('[PantryRouter]', JSON.stringify(diag));
    return { status: 'NOT_IN_PANTRY', diag };
  }

  if (t2.status === 'AMBIGUOUS' && t2.candidate_ids.length > 0) {
    const rawCandidates = t2.candidate_ids
      .map(id => pantryCatalog[id])
      .filter(Boolean);
    const candidates = deduplicateCandidates(rawCandidates);

    if (candidates.length === 1) {
      const diag = {
        pantry_count: pantryCount,
        normalized_query: t1.normalizedQuery,
        tier_used: 'TIER_2_LLM_MATCH',
        top2: t1.scoredTop2,
        reason: 'Deduplicated near-identical candidates to single canonical match'
      };
      logger('[PantryRouter]', JSON.stringify(diag));
      return {
        status: 'MATCH',
        matchedItem: candidates[0],
        matchedId: pantryCatalog.indexOf(candidates[0]),
        diag
      };
    }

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

function parseQtyToken(str) {
  const s = String(str || '').trim();
  const fracMatch = s.match(/^(\d+)\s*\/\s*(\d+)$/);
  if (fracMatch) {
    const den = parseFloat(fracMatch[2]);
    return den > 0 ? parseFloat(fracMatch[1]) / den : 1;
  }
  const mixedMatch = s.match(/^(\d+)\s+(\d+)\s*\/\s*(\d+)$/);
  if (mixedMatch) {
    const den = parseFloat(mixedMatch[3]);
    return den > 0 ? parseFloat(mixedMatch[1]) + (parseFloat(mixedMatch[2]) / den) : 1;
  }
  return parseFloat(s) || 1;
}

function toBaseGramsOrMl(qty, unit) {
  const u = String(unit || '').toLowerCase();
  if (u === 'kg' || u === 'kilogram' || u === 'kilograms') return { val: qty * 1000, kind: 'g' };
  if (u === 'g' || u === 'gm' || u === 'gms' || u === 'gram' || u === 'grams') return { val: qty, kind: 'g' };
  if (u === 'l' || u === 'liter' || u === 'liters' || u === 'litre' || u === 'litres') return { val: qty * 1000, kind: 'ml' };
  if (u === 'ml') return { val: qty, kind: 'ml' };
  return null;
}

function scaleVitalsToObject(vitalsStr, multiplier) {
  const out = {};
  if (!vitalsStr || !Number.isFinite(multiplier) || multiplier <= 0) return out;
  for (const part of String(vitalsStr).split('|')) {
    const idx = part.indexOf(':');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const valRaw = part.slice(idx + 1).trim();
    if (!key || !valRaw) continue;
    const m = valRaw.match(/^([\d.]+)\s*(.*)$/);
    if (!m) {
      out[key] = valRaw;
      continue;
    }
    const scaledVal = Math.round((parseFloat(m[1]) || 0) * multiplier * 10) / 10;
    out[key] = `${scaledVal}${m[2] ? ' ' + m[2].trim() : ''}`;
  }
  return out;
}

/**
 * Pure-JS portion scaler for Pantry items (never sends pantry math to AI).
 * Supports g/kg, ml/l, counts (scoop/capsule/piece/egg), multipliers (2x), and fractions (1/4 tbsp).
 */
export function scalePantryPortionInCode(queryText, item) {
  if (!item) return null;
  const q = String(queryText || '').trim().toLowerCase();

  const baseWeightStr = String(item.servingWeight || item.servingUnit || '').trim();
  const baseUnitStr = String(item.servingUnit || '').trim();

  // Match base gram/ml weight inside servingUnit or servingWeight (e.g. "100 ml", "1 scoop (33g)", "100")
  const gramOrMlBase =
    baseUnitStr.match(/(\d+(?:\.\d+)?)\s*(kg|g|gm|gms|grams?|ml|l|liters?|litres?)\b/i) ||
    baseWeightStr.match(/(\d+(?:\.\d+)?)\s*(kg|g|gm|gms|grams?|ml|l|liters?|litres?)\b/i);

  // If servingWeight is bare number like "100" and servingUnit has ml/g, inherit unit from servingUnit
  const bareBaseNum = !gramOrMlBase && /^\d+(?:\.\d+)?$/.test(baseWeightStr) ? parseFloat(baseWeightStr) : null;
  const countBase = baseUnitStr.match(/^(\d+(?:\.\d+)?)\s*(scoop|scoops|capsule|capsules|cap|caps|tablet|tablets|tab|tabs|piece|pieces|pcs|pc|egg|eggs|slice|slices|tbsp|tsp|cup|cups|bowl|bowls|serving|servings)\b/i);

  const userMatch = q.match(/(?:^|\b)(\d+\s+\d+\/\d+|\d+\/\d+|\d+(?:\.\d+)?)\s*(kg|g|gm|gms|grams?|ml|l|liters?|litres?|x|scoop|scoops|capsule|capsules|cap|caps|tablet|tablets|tab|tabs|piece|pieces|pcs|pc|egg|eggs|slice|slices|tbsp|tsp|cup|cups|bowl|bowls|serving|servings)?\b/i);

  let multiplier = null;
  let displayQty = 1;
  let displayUnit = item.servingUnit || 'serving';

  if (userMatch) {
    const userQty = parseQtyToken(userMatch[1]);
    const userUnit = (userMatch[2] || '').toLowerCase();
    displayQty = userQty;

    if (userUnit === 'x') {
      multiplier = userQty;
      displayUnit = item.servingUnit || 'serving';
    } else if (userUnit && ['kg', 'g', 'gm', 'gms', 'gram', 'grams', 'ml', 'l', 'liter', 'liters', 'litre', 'litres'].includes(userUnit)) {
      const userMass = toBaseGramsOrMl(userQty, userUnit);
      const baseMass = gramOrMlBase
        ? toBaseGramsOrMl(parseFloat(gramOrMlBase[1]), gramOrMlBase[2])
        : (bareBaseNum ? { val: bareBaseNum, kind: userMass.kind } : null);

      if (userMass && baseMass && userMass.val > 0 && baseMass.val > 0 && userMass.kind === baseMass.kind) {
        multiplier = userMass.val / baseMass.val;
        displayQty = userUnit === 'kg' || userUnit === 'l' || userUnit === 'liter' || userUnit === 'liters' || userUnit === 'litre' || userUnit === 'litres'
          ? userMass.val
          : userQty;
        displayUnit = baseMass.kind;
      }
    } else if (countBase) {
      const baseCount = parseFloat(countBase[1]) || 1;
      const norm = (u) => u.replace(/s$/, '').replace(/^cap$/, 'capsule').replace(/^tab$/, 'tablet').replace(/^pcs?$/, 'piece');
      if (!userUnit || norm(userUnit) === norm(countBase[2])) {
        multiplier = userQty / baseCount;
        displayUnit = countBase[2];
      }
    } else if (!userUnit) {
      // Bare number like "2 storia" -> 2 servings
      multiplier = userQty;
      displayUnit = item.servingUnit || 'serving';
    }
  } else {
    // No explicit quantity in text (e.g. "storia tender coconut water") -> 1 serving
    multiplier = 1;
    displayQty = 1;
    displayUnit = item.servingUnit || 'serving';
  }

  if (multiplier === null || !Number.isFinite(multiplier) || multiplier <= 0) {
    return null;
  }

  return {
    matchedPantry: true,
    itemName: item.itemName,
    brand: item.brand,
    category: item.category || 'Pantry',
    quantity: Math.round(displayQty * 100) / 100,
    servingUnit: displayUnit,
    pantryServingUnit: item.servingUnit,
    calories: Math.round((Number(item.calories) || 0) * multiplier),
    protein: Math.round((Number(item.protein) || 0) * multiplier * 10) / 10,
    carbs: Math.round((Number(item.carbs) || 0) * multiplier * 10) / 10,
    fats: Math.round((Number(item.fats) || 0) * multiplier * 10) / 10,
    fiber: Math.round((Number(item.fiber) || 0) * multiplier * 10) / 10,
    sugar: Math.round((Number(item.sugar) || 0) * multiplier * 10) / 10,
    vitalNutrients: scaleVitalsToObject(item.vitals || '', multiplier),
    aliases: item.aliases || ''
  };
}
