import assert from 'node:assert/strict';
import { test } from 'node:test';
import { calculateVatInclusiveBreakdown } from '../vat.js';

test('splits a VAT-inclusive amount without changing the total', () => {
  assert.deepEqual(calculateVatInclusiveBreakdown(150), {
    vatableSales: 133.93,
    vat: 16.07,
    total: 150,
  });
});

test('rounds VAT breakdown to cents and preserves total', () => {
  const result = calculateVatInclusiveBreakdown('112.35');
  assert.equal(Math.round((result.vatableSales + result.vat) * 100), 11235);
  assert.equal(result.total, 112.35);
});

test('rejects invalid or negative amounts', () => {
  assert.throws(() => calculateVatInclusiveBreakdown('abc'), TypeError);
  assert.throws(() => calculateVatInclusiveBreakdown(-1), TypeError);
});
