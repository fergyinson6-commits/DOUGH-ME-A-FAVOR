const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');

const source = fs.readFileSync(path.join(__dirname, '..', 'assets', 'app.js'), 'utf8');
const match = source.match(/function calculateVatInclusiveBreakdown\(amount\) \{[\s\S]*?\n\}/);
assert.ok(match, 'Kiosk VAT-inclusive calculation helper must exist');
const calculateVatInclusiveBreakdown = vm.runInNewContext(`${match[0]}\ncalculateVatInclusiveBreakdown`);

test('Kiosk VAT-inclusive breakdown is included in the unchanged receipt total', () => {
  assert.deepEqual({ ...calculateVatInclusiveBreakdown(150) }, {
    vatableSales: 133.93,
    vat: 16.07,
    total: 150,
  });
});

test('Kiosk rejects invalid VAT-inclusive amounts', () => {
  assert.throws(() => calculateVatInclusiveBreakdown('bad'), (error) => error.name === 'TypeError');
  assert.throws(() => calculateVatInclusiveBreakdown(-0.01), (error) => error.name === 'TypeError');
});

test('Kiosk thermal receipt includes VATable sales, included VAT, and total', () => {
  assert.match(source, /<dt>VATable Sales<\/dt>/);
  assert.match(source, /<dt>VAT \(12%\) included<\/dt>/);
  assert.match(source, /vatBreakdown\.total/);
});

