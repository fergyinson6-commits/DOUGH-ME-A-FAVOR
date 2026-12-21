const assert = require("node:assert/strict");
const { readFile } = require("node:fs/promises");
const path = require("node:path");
const { test } = require("node:test");

const root = path.resolve(__dirname, "../..");

async function readSql(relativePath) {
  return readFile(path.join(root, relativePath), "utf8");
}

function paymentIndexStatements(sql) {
  return (sql.match(/CREATE (?:UNIQUE )?INDEX payments_[a-z0-9_]+[\s\S]*?;/gi) || [])
    .map((statement) => statement.replace(/\s+/g, " ").trim().toLowerCase());
}

function normalizeSql(sql) {
  return sql.replace(/\s+/g, " ").trim().toLowerCase();
}

test("canonical schema carries the payment indexes defined by migration 004", async () => {
  const [migration, schema] = await Promise.all([
    readSql("backend/migrations/004_payment_recording.sql"),
    readSql("database/schema.sql"),
  ]);
  const migrationIndexes = paymentIndexStatements(migration);
  const schemaIndexes = paymentIndexStatements(schema);

  assert.deepEqual(schemaIndexes, migrationIndexes);
  assert.deepEqual(
    migrationIndexes.map((statement) => statement.match(/index (payments_[a-z0-9_]+)/i)[1]),
    [
      "payments_one_paid_per_order_idx",
      "payments_idempotency_key_key",
      "payments_gcash_reference_key",
      "payments_order_history_idx",
      "payments_recorded_by_staff_user_id_idx",
    ],
  );
});

test("historical staff role migration stays unchanged while canonical schema supports Kitchen", async () => {
  const [restriction, kitchenRole, schema] = await Promise.all([
    readSql("backend/migrations/007_staff_roles_admin_cashier_only.sql"),
    readSql("backend/migrations/010_allow_kitchen_staff_role.sql"),
    readSql("database/schema.sql"),
  ]);
  const restrictedRoles = /CHECK\s*\(\s*role\s+IN\s*\('ADMIN',\s*'CASHIER'\)\s*\)/i;
  const supportedRoles = /CHECK\s*\(\s*role\s+IN\s*\('ADMIN',\s*'CASHIER',\s*'KITCHEN'\)\s*\)/i;

  assert.match(schema, supportedRoles);
  assert.match(restriction, /WHERE role NOT IN\s*\('ADMIN',\s*'CASHIER'\)/i);
  assert.match(restriction, restrictedRoles);
  assert.match(kitchenRole, /DROP CONSTRAINT staff_users_role_check[\s\S]*?ADD CONSTRAINT staff_users_role_check/i);
  assert.match(kitchenRole, supportedRoles);
  assert.doesNotMatch(kitchenRole, /^\s*(?:DELETE\s+FROM|UPDATE)\s+public\.staff_users/im);
});

test("GCash duplicate preflight matches the paid-reference index predicate", async () => {
  const migration = await readSql("backend/migrations/004_payment_recording.sql");
  const indexStatement = migration.match(
    /CREATE UNIQUE INDEX payments_gcash_reference_key[\s\S]*?;/i,
  )?.[0];
  const duplicateCheck = migration.match(
    /IF EXISTS\s*\(\s*SELECT lower\(BTRIM\(reference_number\)\)[\s\S]*?HAVING COUNT\(\*\) > 1\s*\)/i,
  )?.[0];

  assert.ok(indexStatement);
  assert.ok(duplicateCheck);

  const indexPredicate = indexStatement.match(/\bWHERE\b([\s\S]*);$/i)?.[1];
  const preflightPredicate = duplicateCheck.match(
    /\bWHERE\b([\s\S]*?)\bGROUP BY\b/i,
  )?.[1];
  assert.equal(normalizeSql(indexPredicate), normalizeSql(preflightPredicate));
});

test("PAID idempotency and staff checks preserve legacy rows but protect new payments", async () => {
  const [migration, schema] = await Promise.all([
    readSql("backend/migrations/004_payment_recording.sql"),
    readSql("database/schema.sql"),
  ]);
  const paidIdempotency = /(?:ADD )?CONSTRAINT payments_paid_idempotency_check[\s\S]*?CHECK\s*\(\s*UPPER\(BTRIM\(payment_status\)\)\s*<>\s*'PAID'[\s\S]*?idempotency_key IS NOT NULL AND request_hash IS NOT NULL[\s\S]*?\)/i;
  const paidStaff = /(?:ADD )?CONSTRAINT payments_paid_staff_attribution_check[\s\S]*?CHECK\s*\(\s*UPPER\(BTRIM\(payment_status\)\)\s*<>\s*'PAID'[\s\S]*?recorded_by_staff_user_id IS NOT NULL[\s\S]*?\)/i;

  assert.match(migration, paidIdempotency);
  assert.match(migration, /payments_paid_idempotency_check[\s\S]*?NOT VALID/i);
  assert.match(schema, paidIdempotency);
  assert.match(schema, /payments_paid_idempotency_check[\s\S]*?NOT VALID/i);
  assert.match(migration, paidStaff);
  assert.match(migration, /payments_paid_staff_attribution_check[\s\S]*?NOT VALID/i);
  assert.match(schema, paidStaff);
  assert.match(schema, /payments_paid_staff_attribution_check[\s\S]*?NOT VALID/i);
  assert.match(migration, /ADD COLUMN request_hash VARCHAR\(64\)/i);
  assert.match(schema, /request_hash VARCHAR\(64\)/i);
  assert.match(migration, /request_hash ~ '\^\[0-9a-f\]\{64\}\$'/i);
  assert.match(schema, /request_hash ~ '\^\[0-9a-f\]\{64\}\$'/i);
  assert.match(migration, /ON DELETE RESTRICT/i);
  assert.match(schema, /ON DELETE RESTRICT/i);

  const requiredColumns = migration.match(
    /VALUES([\s\S]*?)AS required\(column_name\)/i,
  )?.[1];
  assert.ok(requiredColumns);
  for (const column of [
    "id",
    "order_id",
    "payment_method",
    "amount",
    "payment_status",
    "reference_number",
    "created_at",
    "amount_received",
    "change_amount",
  ]) {
    assert.match(requiredColumns, new RegExp(`\\('${column}'\\)`, "i"));
  }
});
