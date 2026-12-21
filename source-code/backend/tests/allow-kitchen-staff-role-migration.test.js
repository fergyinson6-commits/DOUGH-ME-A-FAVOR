"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");

test("Kitchen role migration transactionally expands the existing staff constraint", () => {
  const migration = fs.readFileSync(
    path.join(__dirname, "..", "migrations", "010_allow_kitchen_staff_role.sql"),
    "utf8",
  );

  assert.match(migration, /^\s*BEGIN\s*;/i);
  assert.match(migration, /DROP CONSTRAINT staff_users_role_check/i);
  assert.match(
    migration,
    /CHECK\s*\(\s*role\s+IN\s*\('ADMIN',\s*'CASHIER',\s*'KITCHEN'\)\s*\)/i,
  );
  assert.match(migration, /COMMIT\s*;\s*$/i);
  assert.doesNotMatch(migration, /\b(?:DELETE|TRUNCATE)\b/i);
});
