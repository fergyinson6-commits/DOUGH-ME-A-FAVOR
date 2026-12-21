"use strict";

const assert = require("node:assert/strict");
const { test } = require("node:test");
const {
  createErpNextExportWorker,
  ErpNextExportWorkerError,
} = require("./export-worker");

const lockTime = new Date("2026-12-19T05:00:00.000Z");
const job = {
  id: 1,
  payment_id: 91,
  order_id: 71,
  attempt_count: 1,
  locked_at: lockTime,
};
const sourceRows = [{
  payment_id: 91,
  order_id: 71,
  payment_method: "GCash",
  payment_amount: "118.00",
  payment_status: "PAID",
  paid_at: new Date("2026-12-18T17:30:00.000Z"),
  order_number: "DMF-20261219-00071",
  order_payment_status: "PAID",
  order_subtotal: "118.00",
  order_total_amount: "118.00",
  order_item_id: 4,
  product_id: 1,
  quantity: "2",
  unit_price: "59.00",
  item_subtotal: "118.00",
  erpnext_item_code: "CHEESE-PIZZA-SLICE",
}];

function createPool({ source = sourceRows, hasJob = true } = {}) {
  const calls = [];
  const db = {
    async query(sql, params) {
      calls.push({ kind: "transaction", sql, params });
      if (sql.startsWith("SELECT id")) {
        return { rows: hasJob ? [{ id: job.id }] : [] };
      }
      if (sql.startsWith("UPDATE public.erpnext_pos_invoice_exports")) {
        return { rows: [job], rowCount: 1 };
      }
      return { rows: [], rowCount: 1 };
    },
    release() {
      calls.push({ kind: "release" });
    },
  };
  const pool = {
    async connect() {
      calls.push({ kind: "connect" });
      return db;
    },
    async query(sql, params) {
      calls.push({ kind: "pool", sql, params });
      if (sql.startsWith("SELECT")) return { rows: source };
      return { rows: [], rowCount: 1 };
    },
  };
  return { pool, calls };
}

function createClient({ matches = [], invoiceStatus = 0, total = 118 } = {}) {
  const calls = [];
  const draft = {
    doctype: "Sales Invoice",
    name: "ACC-PSINV-TEST",
    docstatus: invoiceStatus,
    dmf_order_number: "DMF-20261219-00071",
    grand_total: total,
    paid_amount: 118,
  };
  const client = {
    async getLoggedInUser() {
      calls.push("identity");
      return "dmf.integration@doughmeafavor.local";
    },
    async findPosInvoiceByDmfOrderNumber(orderNumber) {
      calls.push(["lookup", orderNumber]);
      return matches;
    },
    async getPosInvoice(name) {
      calls.push(["read", name]);
      return { ...draft, name };
    },
    async createPosInvoice(payload) {
      calls.push(["create", payload]);
      return { name: draft.name };
    },
    async submitPosInvoice(invoice) {
      calls.push(["submit", invoice.name]);
      return { ...invoice, docstatus: 1 };
    },
  };
  return { client, calls };
}

test("worker is disabled by default and does not connect to the database", async () => {
  const { pool, calls } = createPool();
  const worker = createErpNextExportWorker({
    pool,
    getClient: () => ({}),
    env: {},
  });

  assert.deepEqual(await worker.processNextExport(), {
    processed: false,
    reason: "disabled",
  });
  assert.deepEqual(calls, []);
});

test("worker claims, creates, validates, submits, and records a Sales Invoice", async () => {
  const { pool, calls: dbCalls } = createPool();
  const { client, calls: erpCalls } = createClient();
  const worker = createErpNextExportWorker({
    pool,
    getClient: () => client,
    env: { ERPNEXT_POS_INVOICE_EXPORT_WORKER_ENABLED: "true" },
  });

  const result = await worker.processNextExport();

  assert.deepEqual(result, {
    processed: true,
    status: "SUCCEEDED",
    invoice: "ACC-PSINV-TEST",
  });
  assert.ok(erpCalls.some((call) => Array.isArray(call) && call[0] === "create"));
  assert.ok(erpCalls.some((call) => Array.isArray(call) && call[0] === "submit"));
  assert.ok(dbCalls.some((call) => call.kind === "pool" && call.sql.includes("status = 'SUCCEEDED'")));
});

test("worker reconciles an already-submitted invoice without creating or submitting again", async () => {
  const { pool } = createPool();
  const { client, calls } = createClient({
    matches: [{ name: "ACC-PSINV-TEST", docstatus: 1 }],
    invoiceStatus: 1,
  });
  const worker = createErpNextExportWorker({
    pool,
    getClient: () => client,
    env: { ERPNEXT_POS_INVOICE_EXPORT_WORKER_ENABLED: "true" },
  });

  const result = await worker.processNextExport();

  assert.equal(result.status, "SUCCEEDED");
  assert.equal(calls.filter((call) => Array.isArray(call) && call[0] === "create").length, 0);
  assert.equal(calls.filter((call) => Array.isArray(call) && call[0] === "submit").length, 0);
});

test("worker refuses to submit an invoice whose VAT-inclusive total differs", async () => {
  const { pool, calls: dbCalls } = createPool();
  const { client, calls: erpCalls } = createClient({ total: 117.99 });
  const worker = createErpNextExportWorker({
    pool,
    getClient: () => client,
    env: { ERPNEXT_POS_INVOICE_EXPORT_WORKER_ENABLED: "true" },
  });

  const result = await worker.processNextExport();

  assert.deepEqual(result, {
    processed: true,
    status: "FAILED",
    errorCode: "ERPNEXT_INVOICE_TOTAL_MISMATCH",
  });
  assert.equal(erpCalls.some((call) => Array.isArray(call) && call[0] === "submit"), false);
  assert.ok(dbCalls.some((call) => call.kind === "pool" && call.sql.includes("status = 'FAILED'")));
});

test("worker fails safely when ERPNext identity is unexpected", async () => {
  const { pool } = createPool();
  const { client } = createClient();
  client.getLoggedInUser = async () => "wrong-user@example.test";
  const worker = createErpNextExportWorker({
    pool,
    getClient: () => client,
    env: { ERPNEXT_POS_INVOICE_EXPORT_WORKER_ENABLED: "true" },
  });

  const result = await worker.processNextExport();

  assert.equal(result.status, "FAILED");
  assert.equal(result.errorCode, "ERPNEXT_IDENTITY_MISMATCH");
});

test("worker returns empty when no export queue item is available", async () => {
  const { pool } = createPool({ hasJob: false });
  const worker = createErpNextExportWorker({
    pool,
    getClient: () => ({}),
    env: { ERPNEXT_POS_INVOICE_EXPORT_WORKER_ENABLED: "true" },
  });

  assert.deepEqual(await worker.processNextExport(), {
    processed: false,
    reason: "empty",
  });
});

test("worker constructor rejects missing dependencies", () => {
  assert.throws(
    () => createErpNextExportWorker({}),
    (error) => error instanceof ErpNextExportWorkerError
      && error.code === "ERPNEXT_EXPORT_WORKER_UNAVAILABLE",
  );
});
