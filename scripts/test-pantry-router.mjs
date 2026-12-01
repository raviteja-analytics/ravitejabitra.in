import assert from 'node:assert/strict';
import {
  routePantryLookup,
  sanitizeFoodQuery,
  deduplicateCandidates,
  resolvePendingDisambiguation
} from '../api/_pantryRouter.js';

const MOCK_PANTRY = [
  {
    itemName: 'Impact Whey',
    brand: 'Nakpro',
    servingUnit: '1 scoop (33g)',
    calories: 132,
    protein: 24,
    aliases: 'nakpro impact'
  },
  {
    itemName: 'Perform Protein Concentrate',
    brand: 'Nakpro',
    servingUnit: '1 scoop (33g)',
    calories: 128,
    protein: 24,
    aliases: 'nakpro perform, perform concentrate'
  },
  {
    itemName: 'High Protein Oats',
    brand: 'Pintola',
    servingUnit: '50g',
    calories: 196,
    protein: 13,
    aliases: 'pintola oats'
  },
  {
    itemName: 'Lactose Free Milk',
    brand: 'Amul',
    servingUnit: '250ml',
    calories: 145,
    protein: 7.5,
    aliases: 'amul lactose-free milk'
  },
  {
    itemName: 'Chicken Thigh Boneless',
    brand: 'Fresh',
    servingUnit: '100g',
    calories: 190,
    protein: 24,
    aliases: 'boneless chicken thigh'
  },
  {
    itemName: 'Cooked Rice',
    brand: 'Whole Food',
    servingUnit: '100g',
    calories: 130,
    protein: 2.7,
    aliases: 'white rice, plain rice'
  }
];

// Deterministic Mock for Tier 2 Strict Pantry-Only LLM Disambiguation
async function mockCallGemini(contents, config) {
  assert.equal(config.temperature, 0, 'Tier 2 LLM must use temperature = 0');
  const promptText = contents[0].parts[0].text;
  const queryMatch = promptText.match(/User query: "([^"]+)"/);
  const q = (queryMatch ? queryMatch[1] : '').toLowerCase();

  if (q.includes('nakpro') && !q.includes('impact') && !q.includes('perform') && !q.includes('concentrate')) {
    return JSON.stringify({
      status: 'AMBIGUOUS',
      matched_id: null,
      candidate_ids: [0, 1],
      reason: 'Both Nakpro Impact Whey and Nakpro Perform Protein Concentrate match brand Nakpro'
    });
  }

  return JSON.stringify({
    status: 'NOT_IN_PANTRY',
    matched_id: null,
    candidate_ids: [],
    reason: 'Item not found in pantry catalog'
  });
}

async function runTests() {
  const logs = [];
  const logger = (tag, msg) => logs.push(`${tag} ${msg}`);

  // ── Existing 12 Suites ────────────────────────────────────────────
  let r = await routePantryLookup('1 scoop Nakpro Perform Concentrate', MOCK_PANTRY, mockCallGemini, logger);
  assert.equal(r.status, 'MATCH');
  assert.equal(r.matchedItem.itemName, 'Perform Protein Concentrate');
  assert.equal(r.diag.tier_used, 'TIER_1_CODE');

  r = await routePantryLookup('Nakpro Perform', MOCK_PANTRY, mockCallGemini, logger);
  assert.equal(r.status, 'MATCH');
  assert.equal(r.matchedItem.itemName, 'Perform Protein Concentrate');

  r = await routePantryLookup('Nakpro Concentrate', MOCK_PANTRY, mockCallGemini, logger);
  assert.equal(r.status, 'MATCH');
  assert.equal(r.matchedItem.itemName, 'Perform Protein Concentrate');

  r = await routePantryLookup('NAC Pro Perform Concentrate Protein', MOCK_PANTRY, mockCallGemini, logger);
  assert.equal(r.status, 'MATCH');
  assert.equal(r.matchedItem.itemName, 'Perform Protein Concentrate');

  r = await routePantryLookup('Nakpro Impact', MOCK_PANTRY, mockCallGemini, logger);
  assert.equal(r.status, 'MATCH');
  assert.equal(r.matchedItem.itemName, 'Impact Whey');

  r = await routePantryLookup('1 scoop Nakpro Protein', MOCK_PANTRY, mockCallGemini, logger);
  assert.equal(r.status, 'AMBIGUOUS');
  assert.equal(r.candidates.length, 2);

  for (const q of ['100g Pintola Oats', 'Pintola Protein Oats', 'Pintola High Protein Oats']) {
    r = await routePantryLookup(q, MOCK_PANTRY, mockCallGemini, logger);
    assert.equal(r.status, 'MATCH', `Failed on "${q}"`);
    assert.equal(r.matchedItem.itemName, 'High Protein Oats', `Failed on "${q}"`);
  }

  for (const q of ['250ml Amul Lactose Free Milk', 'Amul Lactose-Free Milk']) {
    r = await routePantryLookup(q, MOCK_PANTRY, mockCallGemini, logger);
    assert.equal(r.status, 'MATCH', `Failed on "${q}"`);
    assert.equal(r.matchedItem.itemName, 'Lactose Free Milk', `Failed on "${q}"`);
  }

  r = await routePantryLookup('400g chicken skinless', MOCK_PANTRY, mockCallGemini, logger);
  assert.equal(r.status, 'NOT_IN_PANTRY');

  r = await routePantryLookup('200g chicken thigh boneless', MOCK_PANTRY, mockCallGemini, logger);
  assert.equal(r.status, 'MATCH');
  assert.equal(r.matchedItem.itemName, 'Chicken Thigh Boneless');

  r = await routePantryLookup('1 Masala Dosa', MOCK_PANTRY, mockCallGemini, logger);
  assert.equal(r.status, 'NOT_IN_PANTRY');

  r = await routePantryLookup('Amul Lactose Free Milk', [], mockCallGemini, logger);
  assert.equal(r.status, 'PANTRY_ERROR');

  // ── New Issue 1 & Issue 2 Suites ──────────────────────────────────
  // 13. Input hygiene: strip duplicate consecutive lines and lone "." lines
  const dirtyInput = '1 scoop nakpro concentrate\n.\n1 scoop nakpro concentrate\n...\n';
  assert.equal(sanitizeFoodQuery(dirtyInput), '1 scoop nakpro concentrate');

  // 14. Pending disambiguation: replying "3" selects item #3 and preserves original quantity (not "3 tablets")
  const pendingState = {
    query: '1 scoop nakpro',
    explicitAction: 'log',
    candidates: [
      { itemName: 'Impact Whey', brand: 'Nakpro', servingUnit: '1 scoop (33g)' },
      { itemName: 'Perform Whey Protein', brand: 'Nakpro', servingUnit: '1 scoop (33g)' },
      { itemName: 'Perform Whey Protein Concentrate', brand: 'Nakpro', servingUnit: '1 scoop (33g)' }
    ]
  };
  const numRes = resolvePendingDisambiguation('3', pendingState);
  assert.equal(numRes.resolved, true);
  assert.equal(numRes.chosenItem.itemName, 'Perform Whey Protein Concentrate');
  assert.equal(numRes.preservedPortion, '1 scoop');
  assert.equal(numRes.explicitAction, 'log');
  assert.equal(numRes.selectionMethod, 'numeric_index');

  // 15. Pending disambiguation: partial/case-insensitive name reply resolves cleanly
  const nameRes = resolvePendingDisambiguation('nakpro perform whey protein', pendingState);
  assert.equal(nameRes.resolved, true);
  assert.equal(nameRes.chosenItem.itemName, 'Perform Whey Protein');
  assert.equal(nameRes.preservedPortion, '1 scoop');
  assert.equal(nameRes.selectionMethod, 'candidate_name');

  // 16. Near-duplicate pantry variants ("Nakpro Nutrition Nakpro Perform..." vs "Nakpro Nakpro Perform...")
  const dupPantry = [
    { itemName: 'Nakpro Perform Whey Protein Concentrate', brand: 'Nakpro Nutrition', servingUnit: '1 scoop' },
    { itemName: 'Nakpro Perform Whey Protein Concentrate', brand: 'Nakpro', servingUnit: '1 scoop' },
    { itemName: 'Nakpro Perform Whey Protein', brand: 'Nakpro', servingUnit: '1 scoop' }
  ];
  assert.equal(deduplicateCandidates(dupPantry).length, 2);

  r = await routePantryLookup('1 scoop Nakpro perform whey concentrate', dupPantry, mockCallGemini, logger);
  assert.equal(r.status, 'MATCH');
  assert.equal(r.matchedItem.itemName, 'Nakpro Perform Whey Protein Concentrate');
  assert.equal(r.diag.tier_used, 'TIER_1_CODE');

  r = await routePantryLookup('1 scoop Nakpro Perform Whey Protein', dupPantry, mockCallGemini, logger);
  assert.equal(r.status, 'MATCH');
  assert.equal(r.matchedItem.itemName, 'Nakpro Perform Whey Protein');
  assert.equal(r.diag.tier_used, 'TIER_1_CODE');

  // 17. Rice variety guard: "250g cooked basmati rice" & "250g cooked biryani basmati rice" must NOT match generic "Cooked Rice"
  // Even if a buggy LLM tries to match id 5 (Cooked Rice), the guardrail blocks it!
  const buggyRiceLLM = async () => JSON.stringify({
    status: 'MATCH',
    matched_id: 5,
    candidate_ids: [],
    reason: 'Both are rice'
  });

  for (const riceQ of ['250g cooked basmati rice', '250g cooked biryani basmati rice']) {
    r = await routePantryLookup(riceQ, MOCK_PANTRY, buggyRiceLLM, logger);
    assert.equal(r.status, 'NOT_IN_PANTRY', `Generic rice wrongly matched "${riceQ}"`);
    assert.equal(r.diag.tier_used, 'TIER_3_AI_FALLBACK');
  }

  // 18. Exact full-item match beats longer variant ("50g myfitness peanut butter" -> "MYFITNESS Peanut Butter", not Dark Chocolate)
  const pbPantry = [
    { itemName: 'Peanut Butter', brand: 'MYFITNESS', servingUnit: '1 serving', calories: 203.1, protein: 8.6 },
    { itemName: 'Dark Chocolate Peanut Butter', brand: 'MYFITNESS', servingUnit: '32g', calories: 203.1, protein: 8.6 }
  ];
  r = await routePantryLookup('50g myfitness peanut butter', pbPantry, mockCallGemini, logger);
  assert.equal(r.status, 'MATCH');
  assert.equal(r.matchedItem.itemName, 'Peanut Butter');
  assert.equal(r.diag.tier_used, 'TIER_1_CODE');

  console.log('✅ All 18 Pantry Router & Disambiguation test suites passed!');
}

runTests().catch(err => {
  console.error('❌ Test failed:', err);
  process.exit(1);
});
