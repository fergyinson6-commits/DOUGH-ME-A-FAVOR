"use strict";

const CONFIG = Object.freeze({
  company: "Dough Me A Favor",
  customer: "Walk-in Customer",
  posProfile: "Dough Me A Favor POS",
  currency: "PHP",
  sellingPriceList: "Standard Selling",
  warehouse: "Stores - DMAF",
  taxesAndCharges: "Philippines Tax - DMAF",
  uom: "Nos",
});

class ErpNextInvoicePayloadError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "ErpNextInvoicePayloadError";
    this.code = code;
  }
}

function invalidOrder() {
  throw new ErpNextInvoicePayloadError(
    "ERPNEXT_INVALID_ORDER",
    "Paid DMF order data failed ERPNext invoice validation.",
  );
}

function toCents(value) {
  const number = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(number) || number < 0) invalidOrder();
  return Math.round((number + Number.EPSILON) * 100);
}

function normalizePaymentMethod(value) {
  if (typeof value !== "string") return null;

  switch (value.trim().toUpperCase()) {
    case "CASH":
      return "Cash";
    case "GCASH":
      return "GCash";
    default:
      return null;
  }
}

function manilaDate(value) {
  const date = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(date.getTime())) invalidOrder();

  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Manila",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));

  return `${values.year}-${values.month}-${values.day}`;
}

function buildPosInvoicePayload({ order, payment, items } = {}) {
  const paymentMethod = normalizePaymentMethod(payment?.payment_method);

  if (
    !order
    || !Number.isSafeInteger(order.id)
    || order.id <= 0
    || typeof order.order_number !== "string"
    || !order.order_number.trim()
    || String(order.payment_status || "").toUpperCase() !== "PAID"
    || !payment
    || !Number.isSafeInteger(payment.id)
    || payment.id <= 0
    || payment.order_id !== order.id
    || String(payment.payment_status || "").toUpperCase() !== "PAID"
    || !paymentMethod
    || !Array.isArray(items)
    || items.length === 0
  ) {
    invalidOrder();
  }

  const dueCents = toCents(order.total_amount);
  const paidCents = toCents(payment.amount);

  if (dueCents <= 0 || paidCents !== dueCents) invalidOrder();

  const invoiceItems = [];
  let itemSubtotalCents = 0;

  for (const item of items) {
    if (
      !item
      || !Number.isSafeInteger(item.product_id)
      || item.product_id <= 0
      || typeof item.erpnext_item_code !== "string"
      || !item.erpnext_item_code.trim()
      || !Number.isFinite(Number(item.quantity))
      || Number(item.quantity) <= 0
    ) {
      invalidOrder();
    }

    const qty = Number(item.quantity);
    const rateCents = toCents(item.unit_price);
    const subtotalCents = toCents(item.subtotal);

    if (
      rateCents <= 0
      || subtotalCents !== Math.round(qty * rateCents)
    ) {
      invalidOrder();
    }

    itemSubtotalCents += subtotalCents;
    invoiceItems.push({
      item_code: item.erpnext_item_code,
      qty,
      uom: CONFIG.uom,
      rate: rateCents / 100,
      warehouse: CONFIG.warehouse,
    });
  }

  if (itemSubtotalCents !== toCents(order.subtotal)) invalidOrder();

  return {
    doctype: "Sales Invoice",
    company: CONFIG.company,
    customer: CONFIG.customer,
    pos_profile: CONFIG.posProfile,
    is_pos: 1,
    posting_date: manilaDate(payment.paid_at),
    currency: CONFIG.currency,
    selling_price_list: CONFIG.sellingPriceList,
    update_stock: 1,
    set_warehouse: CONFIG.warehouse,
    taxes_and_charges: CONFIG.taxesAndCharges,
    dmf_order_number: order.order_number.trim(),
    items: invoiceItems,
    payments: [{
      mode_of_payment: paymentMethod,
      amount: paidCents / 100,
    }],
  };
}

module.exports = {
  buildPosInvoicePayload,
  ErpNextInvoicePayloadError,
  CONFIG,
  normalizePaymentMethod,
};
