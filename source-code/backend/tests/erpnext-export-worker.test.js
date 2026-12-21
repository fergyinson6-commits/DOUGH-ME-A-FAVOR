"use strict";

const assert = require("node:assert/strict");
const { test } = require("node:test");
const { createErpNextExportWorker } = require("../erpnext/export-worker");

const LOCKED_AT = "2026-12-18 18:58:21.964144+00:00";

function createPool() {
  const calls = { claimSql: "", success: null, failure: null };

  const pool = {
    calls,
    async connect() {
      return {
        async query(sql) {
          if (sql === "BEGIN" || sql === "COMMIT") return { rows: [] };
          if (sql.includes("SELECT id")) return { rows: [{ id: 7 }] };
          if (sql.includes("SET status = 'PROCESSING'")) {
            calls.claimSql = sql;
            return {
              rows: [{
                id: 7,
                payment_id: 30,
                order_id: 32,
                attempt_count: 1,
                locked_at: LOCKED_AT,
              }],
            };
          }
          throw new Error("Unexpected transaction query.");
        },
        release() {},
      };
    },
    async query(sql, values = []) {
      if (sql.includes("FROM public.payments AS p")) {
        return {
          rows: [{
            payment_id: 30,
            order_id: 32,
            payment_method: "GCASH",
            payment_amount: "899.00",
            payment_status: "PAID",
            paid_at: new Date("2026-12-18T18:58:19.973Z"),
            order_number: "A-TEST-ORDER-003",
            order_payment_status: "PAID",
            order_subtotal: "899.00",
            order_total_amount: "899.00",
            order_item_id: 34,
            product_id: 20,
            quantity: 1,
            unit_price: "899.00",
            item_subtotal: "899.00",
            erpnext_item_code: "BARKADA-COMBO",
          }],
        };
      }
      if (sql.includes("SET status = 'SUCCEEDED'")) {
        calls.success = { sql, values };
        return { rowCount: 1 };
      }
      if (sql.includes("SET status = 'FAILED'")) {
        calls.failure = { sql, values };
        return { rowCount: 1 };
      }
      throw new Error("Unexpected pool query.");
    },
  };

  return pool;
}

function validEnv() {
  return { ERPNEXT_POS_INVOICE_EXPORT_WORKER_ENABLED: "true" };
}

test("worker preserves PostgreSQL microseconds when completing a successful export", async () => {
  const pool = createPool();
  const worker = createErpNextExportWorker({
    pool,
    env: validEnv(),
    getClient: () => ({
      async getLoggedInUser() {
        return "dmf.integration@doughmeafavor.local";
      },
      async findPosInvoiceByDmfOrderNumber() {
        return [];
      },
      async createPosInvoice() {
        return { name: "POS-INV-TEST-0001" };
      },
      async getPosInvoice() {
        return {
          doctype: "Sales Invoice",
          name: "POS-INV-TEST-0001",
          docstatus: 1,
          dmf_order_number: "A-TEST-ORDER-003",
          grand_total: 899,
          paid_amount: 899,
        };
      },
      async submitPosInvoice() {
        throw new Error("A submitted invoice must not be submitted again.");
      },
    }),
  });

  const result = await worker.processNextExport();

  assert.deepEqual(result, {
    processed: true,
    status: "SUCCEEDED",
    invoice: "POS-INV-TEST-0001",
  });
  assert.match(pool.calls.claimSql, /locked_at::text AS locked_at/);
  assert.match(pool.calls.success.sql, /locked_at = \$3::timestamptz/);
  assert.equal(pool.calls.success.values[2], LOCKED_AT);
});

test("worker preserves PostgreSQL microseconds when marking an export failed", async () => {
  const pool = createPool();
  const worker = createErpNextExportWorker({
    pool,
    env: validEnv(),
    getClient: () => ({
      async getLoggedInUser() {
        const error = new Error("ERPNext test request failed.");
        error.code = "ERPNEXT_TEST_FAILURE";
        throw error;
      },
      async findPosInvoiceByDmfOrderNumber() {
        return [];
      },
      async createPosInvoice() {
        throw new Error("Must not create an invoice after identity check fails.");
      },
      async getPosInvoice() {
        throw new Error("Must not be called.");
      },
      async submitPosInvoice() {
        throw new Error("Must not be called.");
      },
    }),
  });

  const result = await worker.processNextExport();

  assert.deepEqual(result, {
    processed: true,
    status: "FAILED",
    errorCode: "ERPNEXT_TEST_FAILURE",
  });
  assert.match(pool.calls.claimSql, /locked_at::text AS locked_at/);
  assert.match(pool.calls.failure.sql, /locked_at = \$4::timestamptz/);
  assert.equal(pool.calls.failure.values[3], LOCKED_AT);
});
