const assert = require("node:assert/strict");
const { readFile } = require("node:fs/promises");
const path = require("node:path");
const { test } = require("node:test");

const backendDirectory = path.resolve(__dirname, "..");

async function read(relativePath) {
  return readFile(path.join(backendDirectory, relativePath), "utf8");
}

test("ERPNext POS Invoice export enqueue is opt-in and shares the payment transaction", async () => {
  const server = await read("server.js");
  const paymentStart = server.indexOf("const paymentResult = await client.query(");
  const enqueueStart = server.indexOf("INSERT INTO public.erpnext_pos_invoice_exports");
  const orderReload = server.indexOf("const updatedOrder = await getOrderRecordById(client, order.id);", enqueueStart);
  const paymentCommit = server.indexOf('await client.query("COMMIT");', orderReload);

  assert.ok(paymentStart >= 0, "payment insert must exist");
  assert.ok(enqueueStart > paymentStart, "queue insert must follow successful payment insert");
  assert.ok(orderReload > enqueueStart, "order response must be built after enqueue");
  assert.ok(paymentCommit > orderReload, "queue insert must commit with the payment transaction");

  const paymentFlow = server.slice(paymentStart, paymentCommit);
  assert.match(paymentFlow, /if\s*\(\s*env\.ERPNEXT_POS_INVOICE_EXPORT_ENABLED\s*===\s*"true"\s*\)/);
  assert.match(paymentFlow, /INSERT INTO public\.erpnext_pos_invoice_exports\s*\(payment_id,\s*order_id\)/);
  assert.match(paymentFlow, /\[paymentResult\.rows\[0\]\.id,\s*order\.id\]/);
  assert.match(paymentFlow, /ON CONFLICT\s*\(payment_id\)\s*DO NOTHING/i);
  assert.doesNotMatch(paymentFlow, /ERPNEXT_POS_INVOICE_EXPORT_ENABLED\s*!==\s*"false"/);
});

test("canonical database schema includes migration 012 queue definition", async () => {
  const [migration, schema] = await Promise.all([
    read("migrations/012_erpnext_pos_invoice_export_queue.sql"),
    readFile(path.resolve(backendDirectory, "../database/schema.sql"), "utf8"),
  ]);
  const normalize = (sql) => sql.replace(/--[^\r\n]*/g, "").replace(/\s+/g, " ").trim().toLowerCase();
  assert.ok(normalize(schema).includes(normalize(migration)));
});