"use strict";

const assert = require("node:assert/strict");
const { test } = require("node:test");

const {
  buildPosInvoicePayload,
  ErpNextInvoicePayloadError,
  normalizePaymentMethod,
} = require("../erpnext/invoice");

function source(paymentMethod = "CASH") {
  return {
    order: {
      id: 1,
      order_number: "DMF-TEST-007",
      payment_status: "PAID",
      subtotal: "59.00",
      total_amount: "59.00",
    },
    payment: {
      id: 2,
      order_id: 1,
      payment_status: "PAID",
      payment_method: paymentMethod,
      amount: "59.00",
      paid_at: "2026-12-18T17:33:26.078Z",
    },
    items: [{
      product_id: 15,
      erpnext_item_code: "SOFT-DRINK",
      quantity: 1,
      unit_price: "59.00",
      subtotal: "59.00",
    }],
  };
}

test("normalizes stored CASH payment method for ERPNext", () => {
  assert.equal(normalizePaymentMethod("CASH"), "Cash");
  assert.equal(normalizePaymentMethod(" cash "), "Cash");
});

test("normalizes stored GCASH payment method for ERPNext", () => {
  assert.equal(normalizePaymentMethod("GCASH"), "GCash");
  assert.equal(normalizePaymentMethod(" gcash "), "GCash");
});

test("rejects unknown or non-string payment methods", () => {
  assert.equal(normalizePaymentMethod("CARD"), null);
  assert.equal(normalizePaymentMethod(""), null);
  assert.equal(normalizePaymentMethod(null), null);
});

test("builds a valid Sales Invoice dry-run payload from uppercase CASH", () => {
  const payload = buildPosInvoicePayload(source("CASH"));

  assert.equal(payload.doctype, "Sales Invoice");
  assert.equal(payload.dmf_order_number, "DMF-TEST-007");
  assert.deepEqual(payload.payments, [{
    mode_of_payment: "Cash",
    amount: 59,
  }]);
  assert.equal(payload.items[0].item_code, "SOFT-DRINK");
  assert.equal(payload.items[0].rate, 59);
});

test("builds a valid Sales Invoice dry-run payload from uppercase GCASH", () => {
  const payload = buildPosInvoicePayload(source("GCASH"));

  assert.deepEqual(payload.payments, [{
    mode_of_payment: "GCash",
    amount: 59,
  }]);
});

test("rejects unsupported payment methods with the safe validation error", () => {
  assert.throws(
    () => buildPosInvoicePayload(source("CARD")),
    (error) => error instanceof ErpNextInvoicePayloadError
      && error.code === "ERPNEXT_INVALID_ORDER",
  );
});
