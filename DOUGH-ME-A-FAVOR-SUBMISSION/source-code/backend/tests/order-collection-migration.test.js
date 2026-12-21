const assert = require("node:assert/strict");
const { readFile } = require("node:fs/promises");
const path = require("node:path");
const { test } = require("node:test");

const migrationPath = path.resolve(__dirname, "../migrations/008_order_collection_audit.sql");

async function readMigration() {
  return readFile(migrationPath, "utf8");
}

test("order collection migration fails closed when prerequisites or legacy audit data are missing", async () => {
  const migration = await readMigration();

  assert.match(migration, /to_regclass\('public\.orders'\) IS NULL/i);
  assert.match(migration, /to_regclass\('public\.staff_users'\) IS NULL/i);
  assert.match(
    migration,
    /WHERE UPPER\(BTRIM\(order_status\)\) = 'COLLECTED'[\s\S]*?RAISE EXCEPTION[\s\S]*?collection audit cannot be inferred/i,
  );
});

test("order collection migration adds restrictive staff attribution and enforces audit consistency", async () => {
  const migration = await readMigration();

  assert.match(migration, /ADD COLUMN collected_at TIMESTAMPTZ/i);
  assert.match(migration, /ADD COLUMN collected_by_staff_user_id INTEGER/i);
  assert.match(migration, /REFERENCES public\.staff_users \(id\)\s+ON DELETE RESTRICT/i);
  assert.match(
    migration,
    /UPPER\(BTRIM\(order_status\)\) = 'COLLECTED'[\s\S]*?collected_at IS NOT NULL[\s\S]*?collected_by_staff_user_id IS NOT NULL/i,
  );
  assert.match(
    migration,
    /UPPER\(BTRIM\(order_status\)\) <> 'COLLECTED'[\s\S]*?collected_at IS NULL[\s\S]*?collected_by_staff_user_id IS NULL/i,
  );
  assert.doesNotMatch(migration, /\b(?:UPDATE|DELETE FROM)\s+public\.orders\b/i);
  assert.doesNotMatch(migration, /\bpayment_status\b|\bpublic\.payments\b/i);
});
