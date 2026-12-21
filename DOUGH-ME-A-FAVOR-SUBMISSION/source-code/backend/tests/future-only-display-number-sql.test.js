const assert = require("node:assert/strict");
const { readFile } = require("node:fs/promises");
const path = require("node:path");
const { test } = require("node:test");

const backendDirectory = path.resolve(__dirname, "..");

async function readBackendFile(relativePath) {
  return readFile(path.join(backendDirectory, relativePath), "utf8");
}

test("Migration 005 does not backfill or constrain historical display values", async () => {
  const migration = await readBackendFile("migrations/005_daily_display_order_numbers.sql");

  assert.match(migration, /ADD COLUMN display_order_date DATE/i);
  assert.match(migration, /ADD COLUMN display_order_number INTEGER/i);
  assert.doesNotMatch(migration, /\bUPDATE\s+public\.orders\b/i);
  assert.doesNotMatch(migration, /\bROW_NUMBER\s*\(/i);
  assert.doesNotMatch(
    migration,
    /ALTER\s+COLUMN\s+display_order_(?:date|number)\s+SET\s+NOT\s+NULL/i,
  );
  assert.equal((migration.match(/\bcreated_at\s+AT\s+TIME\s+ZONE/gi) || []).length, 1);
  assert.equal((migration.match(/NEW\.created_at\s+AT\s+TIME\s+ZONE/gi) || []).length, 1);
});

test("Migration 005 retains protected Manila numbering for future inserts only", async () => {
  const migration = await readBackendFile("migrations/005_daily_display_order_numbers.sql");

  assert.match(migration, /CHECK\s*\(display_order_number\s*>\s*0\)/i);
  assert.match(
    migration,
    /UNIQUE\s*\(\s*display_order_date\s*,\s*display_order_number\s*\)/i,
  );
  assert.match(migration, /CREATE OR REPLACE FUNCTION public\.assign_daily_display_order_number/i);
  assert.match(migration, /IF NEW\.created_at IS NULL THEN/i);
  assert.match(
    migration,
    /NEW\.created_at\s+AT TIME ZONE 'UTC'\s+AT TIME ZONE 'Asia\/Manila'/i,
  );
  assert.match(migration, /INSERT INTO public\.daily_order_counters AS counter/i);
  assert.match(migration, /ON CONFLICT \(order_date\)\s+DO UPDATE SET last_number = counter\.last_number \+ 1/i);
  assert.match(migration, /CREATE TRIGGER orders_assign_daily_display_number\s+BEFORE INSERT ON public\.orders/i);
  assert.equal((migration.match(/INSERT INTO public\.daily_order_counters/g) || []).length, 1);
});

test("Migration 009 clears historical pairs and stays compatible with either Migration 005 nullability", async () => {
  const [migration005, migration009] = await Promise.all([
    readBackendFile("migrations/005_daily_display_order_numbers.sql"),
    readBackendFile("migrations/009_future_only_daily_display_numbers.sql"),
  ]);

  assert.doesNotMatch(migration005, /orders_display_number_pair_check/i);
  assert.match(migration009, /ALTER COLUMN display_order_date DROP NOT NULL/i);
  assert.match(migration009, /ALTER COLUMN display_order_number DROP NOT NULL/i);
  assert.match(
    migration009,
    /UPDATE public\.orders\s+SET display_order_date = NULL,\s*display_order_number = NULL/i,
  );
  assert.match(migration009, /DELETE FROM public\.daily_order_counters/i);
  assert.match(
    migration009,
    /ADD CONSTRAINT orders_display_number_pair_check\s+CHECK\s*\(\(display_order_date IS NULL\)\s*=\s*\(display_order_number IS NULL\)\)/i,
  );
  assert.match(migration009, /SET DEFAULT \(CURRENT_TIMESTAMP AT TIME ZONE 'UTC'\)/i);
  assert.doesNotMatch(migration009, /\bDROP\s+(?:FUNCTION|TRIGGER)\b/i);
});

test("the runner keeps each migration, ledger entry, and rollback in one transaction", async () => {
  const runner = await readBackendFile("migrate.js");
  const begin = runner.indexOf('await client.query("BEGIN")');
  const execute = runner.indexOf("await client.query(sql)", begin);
  const ledgerInsert = runner.indexOf("INSERT INTO public.schema_migrations", execute);
  const commit = runner.indexOf('await client.query("COMMIT")', ledgerInsert);
  const rollback = runner.indexOf('await client.query("ROLLBACK")', ledgerInsert);

  assert.ok(begin >= 0);
  assert.ok(execute > begin);
  assert.ok(ledgerInsert > execute);
  assert.ok(commit > ledgerInsert);
  assert.ok(rollback > ledgerInsert);
});
