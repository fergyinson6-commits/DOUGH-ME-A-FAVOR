"use strict";

const assert = require("node:assert/strict");
const { test } = require("node:test");
const {
  buildPosInvoicePayload,
  ErpNextInvoicePayloadError,
  CONFIG,
} = require("./invoice");

const order = {
  id: 71,
  order_number: "DMF-20261219-00071",
  payment_status: "PAID",
  subtotal: "118.00",
  total_amount: "118.00",
};
const payment = {
  id: 91,
  order_id: 71,
  payment_status: "PAID",
  payment_method: "GCash",
  amount: "118.00",
  paid_at: "2026-12-18T17:30:00.000Z",
};
const items = [{
  product_id: 1,
  erpnext_item_code: "CHEESE-PIZZA-SLICE",
  quantity: "2",
  unit_price: "59.00",
  subtotal: "118.00",
}];

test("builds VAT-inclusive Sales Invoice with stock deduction and correct ERPNext mappings", () => {
  const result = buildPosInvoicePayload({ order, payment, items });

  assert.deepEqual(result, {
    doctype: "Sales Invoice",
    company: CONFIG.company,
    customer: CONFIG.customer,
    pos_profile: CONFIG.posProfile,
    is_pos: 1,
    posting_date: "2026-12-19",
    currency: "PHP",
    selling_price_list: "Standard Selling",
    update_stock: 1,
    set_warehouse: "Stores - DMAF",
    taxes_and_charges: "Philippines Tax - DMAF",
    dmf_order_number: order.order_number,
    items: [{
      item_code: "CHEESE-PIZZA-SLICE",
      qty: 2,
      uom: "Nos",
      rate: 59,
      warehouse: "Stores - DMAF",
    }],
    payments: [{ mode_of_payment: "GCash", amount: 118 }],
  });
});

test("supports Cash payments without treating cash change as invoice payment", () => {
  const result = buildPosInvoicePayload({
    order,
    payment: { ...payment, payment_method: "Cash", amount_received: "150.00", change_amount: "32.00" },
    items,
  });

  assert.deepEqual(result.payments, [{ mode_of_payment: "Cash", amount: 118 }]);
});

test("rejects unpaid, mismatched, unsupported, or incomplete payment data", () => {
  const invalidCases = [
    { order: { ...order, payment_status: "PENDING" }, payment, items },
    { order, payment: { ...payment, payment_status: "PENDING" }, items },
    { order, payment: { ...payment, order_id: 72 }, items },
    { order, payment: { ...payment, amount: "117.99" }, items },
    { order, payment: { ...payment, payment_method: "Card" }, items },
    { order, payment, items: [] },
    { order, payment, items: [{ ...items[0], erpnext_item_code: "" }] },
    { order, payment, items: [{ ...items[0], subtotal: "100.00" }] },
    { order: { ...order, subtotal: "100.00" }, payment, items },
  ];

  for (const input of invalidCases) {
    assert.throws(
      () => buildPosInvoicePayload(input),
      (error) => error instanceof ErpNextInvoicePayloadError
        && error.code === "ERPNEXT_INVALID_ORDER",
    );
  }
});

test("rejects missing Manila posting date", () => {
  assert.throws(
    () => buildPosInvoicePayload({
      order,
      payment: { ...payment, paid_at: "not-a-date" },
      items,
    }),
    (error) => error.code === "ERPNEXT_INVALID_ORDER",
  );
});
