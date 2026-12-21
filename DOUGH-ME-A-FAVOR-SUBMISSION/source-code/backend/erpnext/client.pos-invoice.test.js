"use strict";

const assert = require("node:assert/strict");
const { test } = require("node:test");
const { createErpNextClient, ErpNextClientError } = require("./client");

const TEST_ENV = {
  ERPNEXT_BASE_URL: "https://erp.example.test",
  ERPNEXT_API_KEY: "test-api-key",
  ERPNEXT_API_SECRET: "test-api-secret",
};

function response(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

const draftInvoice = {
  doctype: "Sales Invoice",
  customer: "Walk-in Customer",
  dmf_order_number: "DMF-TEST-001",
  items: [{ item_code: "CHEESE-PIZZA-SLICE", qty: 1, rate: 59 }],
  payments: [{ mode_of_payment: "Cash", amount: 59 }],
};

test("creates a Sales Invoice using authenticated JSON POST", async () => {
  let capturedUrl;
  let capturedOptions;
  const client = createErpNextClient({
    env: TEST_ENV,
    fetchImpl: async (url, options) => {
      capturedUrl = url;
      capturedOptions = options;
      return response({ data: { ...draftInvoice, name: "ACC-PSINV-TEST", docstatus: 0 } });
    },
  });

  const result = await client.createPosInvoice(draftInvoice);

  assert.equal(result.name, "ACC-PSINV-TEST");
  assert.equal(capturedUrl, "https://erp.example.test/api/resource/Sales%20Invoice");
  assert.equal(capturedOptions.method, "POST");
  assert.equal(capturedOptions.headers.Authorization, "token test-api-key:test-api-secret");
  assert.equal(capturedOptions.headers["Content-Type"], "application/json");
  assert.deepEqual(JSON.parse(capturedOptions.body), draftInvoice);
  assert.equal(capturedOptions.redirect, "error");
});

test("submits only a named draft Sales Invoice through Frappe submit RPC", async () => {
  const invoice = { ...draftInvoice, name: "ACC-PSINV-TEST", docstatus: 0 };
  let capturedUrl;
  let capturedOptions;
  const client = createErpNextClient({
    env: TEST_ENV,
    fetchImpl: async (url, options) => {
      capturedUrl = url;
      capturedOptions = options;
      return response({ message: { ...invoice, docstatus: 1 } });
    },
  });

  const result = await client.submitPosInvoice(invoice);

  assert.equal(result.docstatus, 1);
  assert.equal(capturedUrl, "https://erp.example.test/api/method/frappe.client.submit");
  assert.equal(capturedOptions.method, "POST");
  assert.deepEqual(JSON.parse(capturedOptions.body), { doc: JSON.stringify(invoice) });
});

test("looks up Sales Invoice by the unique DMF order number before retries", async () => {
  let capturedUrl;
  const client = createErpNextClient({
    env: TEST_ENV,
    fetchImpl: async (url) => {
      capturedUrl = new URL(url);
      return response({ data: [{ name: "ACC-PSINV-TEST", docstatus: 1, dmf_order_number: "DMF-TEST-001" }] });
    },
  });

  const result = await client.findPosInvoiceByDmfOrderNumber("DMF-TEST-001");

  assert.equal(result.length, 1);
  assert.equal(capturedUrl.pathname, "/api/resource/Sales%20Invoice");
  assert.deepEqual(JSON.parse(capturedUrl.searchParams.get("filters")), [
    ["Sales Invoice", "dmf_order_number", "=", "DMF-TEST-001"],
  ]);
});

test("rejects incomplete Sales Invoice create and submit payloads", async () => {
  const client = createErpNextClient({ env: TEST_ENV, fetchImpl: async () => response({}) });

  await assert.rejects(
    client.createPosInvoice({ doctype: "Sales Invoice", items: [], payments: [] }),
    (error) => error instanceof ErpNextClientError && error.code === "ERPNEXT_INVALID_REQUEST",
  );
  await assert.rejects(
    client.submitPosInvoice({ doctype: "Sales Invoice", name: "ACC-PSINV-TEST", docstatus: 1 }),
    (error) => error instanceof ErpNextClientError && error.code === "ERPNEXT_INVALID_REQUEST",
  );
});

test("sanitizes Sales Invoice create failures", async () => {
  const client = createErpNextClient({
    env: TEST_ENV,
    fetchImpl: async () => response({ exception: "sensitive traceback" }, 403),
  });

  await assert.rejects(
    client.createPosInvoice(draftInvoice),
    (error) => error.code === "ERPNEXT_HTTP_ERROR"
      && error.httpStatus === 403
      && !error.message.includes("sensitive"),
  );
});

test("reads a Sales Invoice draft by its ERPNext name", async () => {
  let capturedUrl;
  let capturedOptions;
  const client = createErpNextClient({
    env: TEST_ENV,
    fetchImpl: async (url, options) => {
      capturedUrl = url;
      capturedOptions = options;
      return response({ data: { ...draftInvoice, name: "ACC-PSINV-TEST", docstatus: 0, grand_total: 118 } });
    },
  });

  const result = await client.getPosInvoice("ACC-PSINV-TEST");

  assert.equal(result.docstatus, 0);
  assert.equal(result.grand_total, 118);
  assert.equal(capturedUrl, "https://erp.example.test/api/resource/Sales%20Invoice/ACC-PSINV-TEST");
  assert.equal(capturedOptions.method, "GET");
});
