const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const { randomBytes } = require("node:crypto");
const { readFile } = require("node:fs/promises");
const path = require("node:path");
const { test } = require("node:test");
const { Pool } = require("pg");

const backendDirectory = path.resolve(__dirname, "..");
const migrationPath = path.join(backendDirectory, "migrations", "012_erpnext_pos_invoice_export_queue.sql");
const runId = randomBytes(8).toString("hex");
const containerName = `dmf-export-queue-${process.pid}-${runId}`;
const containerLabel = "com.dough-me-a-favor.erpnext-export-queue-test";
const password = randomBytes(24).toString("hex");
let pool;
let containerStarted = false;

function docker(args) {
  const result = spawnSync("docker", args, { encoding: "utf8", windowsHide: true });
  if (result.error || result.status !== 0) {
    throw new Error(`Docker command failed: ${result.error?.message || result.stderr.trim()}`);
  }
  return result.stdout.trim();
}

test("Migration 012 creates a future-only, idempotent ERPNext invoice export queue", { timeout: 180000 }, async (t) => {
  t.after(async () => {
    if (pool) await pool.end();
    if (containerStarted) {
      const inspection = spawnSync("docker", ["inspect", "--format", `{{index .Config.Labels "${containerLabel}"}}`, containerName], { encoding: "utf8", windowsHide: true });
      if (inspection.status === 0 && inspection.stdout.trim() === runId) {
        docker(["rm", "--force", "--volumes", containerName]);
      }
    }
  });

  docker(["run", "--detach", "--pull=never", "--name", containerName, "--label", `${containerLabel}=${runId}`, "--publish", "127.0.0.1::5432", "--env", "POSTGRES_USER=postgres", "--env", `POSTGRES_PASSWORD=${password}`, "--env", "POSTGRES_DB=postgres", "postgres:18"]);
  containerStarted = true;
  const port = Number(docker(["port", containerName, "5432/tcp"]).match(/127\.0\.0\.1:(\d+)/)?.[1]);
  assert.ok(Number.isInteger(port) && port > 0);

  pool = new Pool({ host: "127.0.0.1", port, database: "postgres", user: "postgres", password, connectionTimeoutMillis: 1000, max: 3 });
  let ready = false;
  for (let attempt = 0; attempt < 60 && !ready; attempt += 1) {
    try { await pool.query("SELECT 1"); ready = true; } catch { await new Promise((resolve) => setTimeout(resolve, 500)); }
  }
  assert.equal(ready, true, "disposable PostgreSQL 18 must become ready");

  await pool.query(`
    CREATE TABLE public.orders (id INTEGER PRIMARY KEY);
    CREATE TABLE public.payments (id INTEGER PRIMARY KEY, order_id INTEGER NOT NULL REFERENCES public.orders(id));
    INSERT INTO public.orders (id) VALUES (1), (2);
    INSERT INTO public.payments (id, order_id) VALUES (10, 1), (20, 2);
  `);
  const sql = await readFile(migrationPath, "utf8");
  await pool.query(sql);

  const initial = await pool.query("SELECT COUNT(*)::integer AS count FROM public.erpnext_pos_invoice_exports");
  assert.equal(initial.rows[0].count, 0, "existing payments must not be backfilled");

  await pool.query(`INSERT INTO public.erpnext_pos_invoice_exports (payment_id, order_id) VALUES (20, 2)`);
  await assert.rejects(
    pool.query(`INSERT INTO public.erpnext_pos_invoice_exports (payment_id, order_id) VALUES (20, 2)`),
    (error) => error.code === "23505",
  );
  await assert.rejects(
    pool.query(`INSERT INTO public.erpnext_pos_invoice_exports (payment_id, order_id, status) VALUES (10, 1, 'UNKNOWN')`),
    (error) => error.code === "23514",
  );
  await assert.rejects(
    pool.query(`INSERT INTO public.erpnext_pos_invoice_exports (payment_id, order_id) VALUES (999, 1)`),
    (error) => error.code === "23503",
  );
  await pool.query(`UPDATE public.erpnext_pos_invoice_exports SET status = 'SUCCEEDED', erpnext_pos_invoice = 'POS-INV-TEST', completed_at = CURRENT_TIMESTAMP WHERE payment_id = 20`);
  const completed = await pool.query(`SELECT status, erpnext_pos_invoice FROM public.erpnext_pos_invoice_exports WHERE payment_id = 20`);
  assert.deepEqual(completed.rows[0], { status: "SUCCEEDED", erpnext_pos_invoice: "POS-INV-TEST" });
});
