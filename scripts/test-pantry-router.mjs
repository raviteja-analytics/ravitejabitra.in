import assert from 'node:assert/strict';
import { routePantryLookup } from '../api/_pantryRouter.js';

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

  // 1. Nakpro Perform Concentrate -> Perform Protein Concentrate
  let r = await routePantryLookup('1 scoop Nakpro Perform Concentrate', MOCK_PANTRY, mockCallGemini, logger);
  assert.equal(r.status, 'MATCH');
  assert.equal(r.matchedItem.itemName, 'Perform Protein Concentrate');
  assert.equal(r.diag.tier_used, 'TIER_1_CODE');

  // 2. Nakpro Perform -> Perform Protein Concentrate
  r = await routePantryLookup('Nakpro Perform', MOCK_PANTRY, mockCallGemini, logger);
  assert.equal(r.status, 'MATCH');
  assert.equal(r.matchedItem.itemName, 'Perform Protein Concentrate');
  assert.equal(r.diag.tier_used, 'TIER_1_CODE');

  // 3. Nakpro Concentrate -> Perform Protein Concentrate
  r = await routePantryLookup('Nakpro Concentrate', MOCK_PANTRY, mockCallGemini, logger);
  assert.equal(r.status, 'MATCH');
  assert.equal(r.matchedItem.itemName, 'Perform Protein Concentrate');
  assert.equal(r.diag.tier_used, 'TIER_1_CODE');

  // 4. Voice typo: NAC Pro Perform Concentrate Protein -> Perform Protein Concentrate
  r = await routePantryLookup('NAC Pro Perform Concentrate Protein', MOCK_PANTRY, mockCallGemini, logger);
  assert.equal(r.status, 'MATCH');
  assert.equal(r.matchedItem.itemName, 'Perform Protein Concentrate');
  assert.equal(r.diag.tier_used, 'TIER_1_CODE');

  // 5. Nakpro Impact -> Impact Whey
  r = await routePantryLookup('Nakpro Impact', MOCK_PANTRY, mockCallGemini, logger);
  assert.equal(r.status, 'MATCH');
  assert.equal(r.matchedItem.itemName, 'Impact Whey');
  assert.equal(r.diag.tier_used, 'TIER_1_CODE');

  // 6. Nakpro Protein -> AMBIGUOUS (Impact Whey vs Perform Protein Concentrate)
  r = await routePantryLookup('1 scoop Nakpro Protein', MOCK_PANTRY, mockCallGemini, logger);
  assert.equal(r.status, 'AMBIGUOUS');
  assert.equal(r.candidates.length, 2);
  assert.equal(r.diag.tier_used, 'TIER_2_AMBIGUOUS');

  // 7. Pintola Oats / Pintola Protein Oats / Pintola High Protein Oats -> High Protein Oats
  for (const q of ['100g Pintola Oats', 'Pintola Protein Oats', 'Pintola High Protein Oats']) {
    r = await routePantryLookup(q, MOCK_PANTRY, mockCallGemini, logger);
    assert.equal(r.status, 'MATCH', `Failed on "${q}"`);
    assert.equal(r.matchedItem.itemName, 'High Protein Oats', `Failed on "${q}"`);
    assert.equal(r.diag.tier_used, 'TIER_1_CODE', `Failed on "${q}"`);
  }

  // 8. Amul Lactose Free Milk (and hyphenated variant) -> Lactose Free Milk
  for (const q of ['250ml Amul Lactose Free Milk', 'Amul Lactose-Free Milk']) {
    r = await routePantryLookup(q, MOCK_PANTRY, mockCallGemini, logger);
    assert.equal(r.status, 'MATCH', `Failed on "${q}"`);
    assert.equal(r.matchedItem.itemName, 'Lactose Free Milk', `Failed on "${q}"`);
    assert.equal(r.diag.tier_used, 'TIER_1_CODE', `Failed on "${q}"`);
  }

  // 9. Conflict guardrail: chicken skinless -> NOT_IN_PANTRY (never matches Chicken Thigh Boneless)
  r = await routePantryLookup('400g chicken skinless', MOCK_PANTRY, mockCallGemini, logger);
  assert.equal(r.status, 'NOT_IN_PANTRY');
  assert.equal(r.diag.tier_used, 'TIER_3_AI_FALLBACK');

  // 10. Chicken Thigh Boneless -> still matches Chicken Thigh Boneless
  r = await routePantryLookup('200g chicken thigh boneless', MOCK_PANTRY, mockCallGemini, logger);
  assert.equal(r.status, 'MATCH');
  assert.equal(r.matchedItem.itemName, 'Chicken Thigh Boneless');

  // 11. Masala Dosa (not in pantry) -> NOT_IN_PANTRY
  r = await routePantryLookup('1 Masala Dosa', MOCK_PANTRY, mockCallGemini, logger);
  assert.equal(r.status, 'NOT_IN_PANTRY');
  assert.equal(r.diag.tier_used, 'TIER_3_AI_FALLBACK');

  // 12. Empty pantry guard -> PANTRY_ERROR (never falls back to AI)
  r = await routePantryLookup('Amul Lactose Free Milk', [], mockCallGemini, logger);
  assert.equal(r.status, 'PANTRY_ERROR');
  assert.equal(r.diag.tier_used, 'PANTRY_LOAD_ERROR');

  console.log('✅ All 12 Pantry-First 3-Tier Router test suites passed!\n');
  console.log('Diagnostic Logs Sample:');
  logs.forEach(l => console.log(' ', l));
}

runTests().catch(err => {
  console.error('❌ Test failed:', err);
  process.exit(1);
});
