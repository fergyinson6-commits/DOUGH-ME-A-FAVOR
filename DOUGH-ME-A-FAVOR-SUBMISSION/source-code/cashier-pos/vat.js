export function calculateVatInclusiveBreakdown(amount) {
  const numericAmount = Number(amount);
  if (!Number.isFinite(numericAmount) || numericAmount < 0) {
    throw new TypeError('A valid non-negative VAT-inclusive amount is required.');
  }
  const totalCents = Math.round(numericAmount * 100);
  if (!Number.isSafeInteger(totalCents)) {
    throw new RangeError('The VAT-inclusive amount exceeds the supported range.');
  }
  const vatableSalesCents = Math.round(totalCents / 1.12);
  const vatCents = totalCents - vatableSalesCents;
  return {
    vatableSales: vatableSalesCents / 100,
    vat: vatCents / 100,
    total: totalCents / 100,
  };
}
