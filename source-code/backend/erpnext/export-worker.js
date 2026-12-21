"use strict";

const { buildPosInvoicePayload } = require("./invoice");

const DEFAULT_RETRY_BASE_MS = 60_000;
const MAX_RETRY_DELAY_MS = 60 * 60 * 1000;
const CLAIM_LEASE_MINUTES = 5;

class ErpNextExportWorkerError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "ErpNextExportWorkerError";
    this.code = code;
  }
}

function cents(value) {
  const number = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(number) || number < 0) {
    throw new ErpNextExportWorkerError(
      "ERPNEXT_INVOICE_TOTAL_INVALID",
      "ERPNext POS Invoice total is invalid.",
    );
  }
  return Math.round((number + Number.EPSILON) * 100);
}

function safeErrorCode(error) {
  const code = typeof error?.code === "string" ? error.code : "";
  return /^[A-Z0-9_]{1,64}$/.test(code) ? code : "ERPNEXT_EXPORT_FAILED";
}

function createErpNextExportWorker({
  pool,
  getClient,
  env = process.env,
  retryBaseMs = DEFAULT_RETRY_BASE_MS,
  maxRetryDelayMs = MAX_RETRY_DELAY_MS,
} = {}) {
  if (!pool || typeof pool.connect !== "function" || typeof getClient !== "function") {
    throw new ErpNextExportWorkerError(
      "ERPNEXT_EXPORT_WORKER_UNAVAILABLE",
      "ERPNext export worker dependencies are unavailable.",
    );
  }

  async function claimNextExport() {
    const db = await pool.connect();
    let transactionStarted = false;

    try {
      await db.query("BEGIN");
      transactionStarted = true;

      const pending = await db.query(
        [
          "SELECT id",
          "FROM public.erpnext_pos_invoice_exports",
          "WHERE (",
          "  status IN ('PENDING', 'FAILED')",
          "  AND available_at <= CURRENT_TIMESTAMP",
          ") OR (",
          "  status = 'PROCESSING'",
          "  AND locked_at < CURRENT_TIMESTAMP - ($1 * INTERVAL '1 minute')",
          ")",
          "ORDER BY available_at ASC, id ASC",
          "FOR UPDATE SKIP LOCKED",
          "LIMIT 1",
        ].join("\n"),
        [CLAIM_LEASE_MINUTES],
      );

      if (pending.rows.length === 0) {
        await db.query("COMMIT");
        transactionStarted = false;
        return null;
      }

      const claimed = await db.query(
        [
          "UPDATE public.erpnext_pos_invoice_exports",
          "SET status = 'PROCESSING',",
          "    attempt_count = attempt_count + 1,",
          "    locked_at = CURRENT_TIMESTAMP,",
          "    updated_at = CURRENT_TIMESTAMP",
          "WHERE id = $1",
          "RETURNING id, payment_id, order_id, attempt_count, locked_at::text AS locked_at",
        ].join("\n"),
        [pending.rows[0].id],
      );

      if (claimed.rows.length !== 1) {
        throw new ErpNextExportWorkerError(
          "ERPNEXT_EXPORT_CLAIM_FAILED",
          "ERPNext export queue item could not be claimed.",
        );
      }

      await db.query("COMMIT");
      transactionStarted = false;
      return claimed.rows[0];
    } catch (error) {
      if (transactionStarted) await db.query("ROLLBACK").catch(() => {});
      throw error;
    } finally {
      db.release();
    }
  }

  async function loadExportData(job) {
    const result = await pool.query(
      [
        "SELECT",
        "  p.id AS payment_id,",
        "  p.order_id,",
        "  p.payment_method,",
        "  p.amount AS payment_amount,",
        "  p.payment_status,",
        "  p.paid_at,",
        "  o.order_number,",
        "  o.payment_status AS order_payment_status,",
        "  o.subtotal AS order_subtotal,",
        "  o.total_amount AS order_total_amount,",
        "  oi.id AS order_item_id,",
        "  oi.product_id,",
        "  oi.quantity,",
        "  oi.unit_price,",
        "  oi.subtotal AS item_subtotal,",
        "  product.erpnext_item_code",
        "FROM public.payments AS p",
        "JOIN public.orders AS o ON o.id = p.order_id",
        "JOIN public.order_items AS oi ON oi.order_id = o.id",
        "JOIN public.products AS product ON product.id = oi.product_id",
        "WHERE p.id = $1 AND o.id = $2",
        "ORDER BY oi.id ASC",
      ].join("\n"),
      [job.payment_id, job.order_id],
    );

    if (!Array.isArray(result.rows) || result.rows.length === 0) {
      throw new ErpNextExportWorkerError(
        "ERPNEXT_EXPORT_SOURCE_MISSING",
        "Paid DMF order data is missing for ERPNext export.",
      );
    }

    const first = result.rows[0];
    if (result.rows.some((row) =>
      row.payment_id !== first.payment_id
      || row.order_id !== first.order_id
      || row.order_number !== first.order_number
    )) {
      throw new ErpNextExportWorkerError(
        "ERPNEXT_EXPORT_SOURCE_INVALID",
        "Paid DMF order data is inconsistent.",
      );
    }

    return {
      order: {
        id: first.order_id,
        order_number: first.order_number,
        payment_status: first.order_payment_status,
        subtotal: first.order_subtotal,
        total_amount: first.order_total_amount,
      },
      payment: {
        id: first.payment_id,
        order_id: first.order_id,
        payment_status: first.payment_status,
        payment_method: first.payment_method,
        amount: first.payment_amount,
        paid_at: first.paid_at,
      },
      items: result.rows.map((row) => ({
        product_id: row.product_id,
        erpnext_item_code: row.erpnext_item_code,
        quantity: row.quantity,
        unit_price: row.unit_price,
        subtotal: row.item_subtotal,
      })),
    };
  }

  function validateInvoice(invoice, payload) {
    if (
      !invoice
      || invoice.doctype !== "Sales Invoice"
      || invoice.dmf_order_number !== payload.dmf_order_number
      || ![0, 1].includes(Number(invoice.docstatus))
      || cents(invoice.grand_total) !== cents(payload.payments[0].amount)
    ) {
      throw new ErpNextExportWorkerError(
        "ERPNEXT_INVOICE_TOTAL_MISMATCH",
        "ERPNext POS Invoice does not match the paid DMF order total.",
      );
    }

    if (
      invoice.paid_amount !== undefined && invoice.paid_amount !== null
      && cents(invoice.paid_amount) !== cents(payload.payments[0].amount)
    ) {
      throw new ErpNextExportWorkerError(
        "ERPNEXT_INVOICE_PAYMENT_MISMATCH",
        "ERPNext POS Invoice payment does not match the DMF payment.",
      );
    }
  }

  async function finishSuccess(job, invoiceName) {
    const result = await pool.query(
      [
        "UPDATE public.erpnext_pos_invoice_exports",
        "SET status = 'SUCCEEDED',",
        "    erpnext_pos_invoice = $2,",
        "    last_error_code = NULL,",
        "    locked_at = NULL,",
        "    completed_at = CURRENT_TIMESTAMP,",
        "    updated_at = CURRENT_TIMESTAMP",
        "WHERE id = $1 AND status = 'PROCESSING' AND locked_at = $3::timestamptz",
      ].join("\n"),
      [job.id, invoiceName, job.locked_at],
    );

    if (result.rowCount !== 1) {
      throw new ErpNextExportWorkerError(
        "ERPNEXT_EXPORT_LEASE_LOST",
        "ERPNext export queue lease was lost before completion.",
      );
    }
  }

  async function finishFailure(job, error) {
    const delayMs = Math.min(
      retryBaseMs * (2 ** Math.max(0, job.attempt_count - 1)),
      maxRetryDelayMs,
    );

    await pool.query(
      [
        "UPDATE public.erpnext_pos_invoice_exports",
        "SET status = 'FAILED',",
        "    last_error_code = $2,",
        "    available_at = CURRENT_TIMESTAMP + ($3 * INTERVAL '1 millisecond'),",
        "    locked_at = NULL,",
        "    updated_at = CURRENT_TIMESTAMP",
        "WHERE id = $1 AND status = 'PROCESSING' AND locked_at = $4::timestamptz",
      ].join("\n"),
      [job.id, safeErrorCode(error), delayMs, job.locked_at],
    );
  }

  async function processNextExport() {
    if (env.ERPNEXT_POS_INVOICE_EXPORT_WORKER_ENABLED !== "true") {
      return { processed: false, reason: "disabled" };
    }

    const job = await claimNextExport();
    if (!job) return { processed: false, reason: "empty" };

    try {
      const source = await loadExportData(job);
      const payload = buildPosInvoicePayload(source);
      const client = getClient();

      if (
        !client
        || typeof client.getLoggedInUser !== "function"
        || typeof client.findPosInvoiceByDmfOrderNumber !== "function"
        || typeof client.getPosInvoice !== "function"
        || typeof client.createPosInvoice !== "function"
        || typeof client.submitPosInvoice !== "function"
      ) {
        throw new ErpNextExportWorkerError(
          "ERPNEXT_CLIENT_UNAVAILABLE",
          "ERPNext POS Invoice API methods are unavailable.",
        );
      }

      const identity = await client.getLoggedInUser();
      if (identity !== "dmf.integration@doughmeafavor.local") {
        throw new ErpNextExportWorkerError(
          "ERPNEXT_IDENTITY_MISMATCH",
          "ERPNext authenticated as an unexpected integration account.",
        );
      }

      const matches = await client.findPosInvoiceByDmfOrderNumber(
        payload.dmf_order_number,
      );

      if (!Array.isArray(matches) || matches.length > 1) {
        throw new ErpNextExportWorkerError(
          "ERPNEXT_INVOICE_REFERENCE_CONFLICT",
          "ERPNext contains conflicting POS Invoice references for this order.",
        );
      }

      let invoice;
      if (matches.length === 1) {
        invoice = await client.getPosInvoice(matches[0].name);
      } else {
        const created = await client.createPosInvoice(payload);
        invoice = await client.getPosInvoice(created.name);
      }

      validateInvoice(invoice, payload);

      if (Number(invoice.docstatus) === 2) {
        throw new ErpNextExportWorkerError(
          "ERPNEXT_INVOICE_CANCELLED",
          "The linked ERPNext POS Invoice is cancelled.",
        );
      }

      if (Number(invoice.docstatus) === 0) {
        invoice = await client.submitPosInvoice(invoice);
      }

      if (
        Number(invoice?.docstatus) !== 1
        || typeof invoice.name !== "string"
        || !invoice.name.trim()
      ) {
        const invoiceName = invoice?.name || matches[0]?.name;
        if (!invoiceName) {
          throw new ErpNextExportWorkerError(
            "ERPNEXT_INVOICE_SUBMIT_UNCONFIRMED",
            "ERPNext POS Invoice submission could not be confirmed.",
          );
        }
        const confirmed = await client.getPosInvoice(invoiceName);
        if (Number(confirmed?.docstatus) !== 1) {
          throw new ErpNextExportWorkerError(
            "ERPNEXT_INVOICE_SUBMIT_UNCONFIRMED",
            "ERPNext POS Invoice submission could not be confirmed.",
          );
        }
        invoice = confirmed;
      }

      await finishSuccess(job, invoice.name);
      return { processed: true, status: "SUCCEEDED", invoice: invoice.name };
    } catch (error) {
      await finishFailure(job, error);
      return { processed: true, status: "FAILED", errorCode: safeErrorCode(error) };
    }
  }

  return Object.freeze({ processNextExport });
}

module.exports = {
  createErpNextExportWorker,
  ErpNextExportWorkerError,
};
