const assert = require("node:assert/strict");
const { test } = require("node:test");
const bcrypt = require("bcryptjs");
const {
  normalizeUsername,
  resetAdminPassword,
  validatePassword,
  validateTarget,
} = require("../reset-admin-password");

const STAGING_ENV = {
  DB_HOST: "127.0.0.1",
  DB_PORT: "5433",
  DB_NAME: "dmf_test",
  DB_USER: "dmf_test",
};

test("validates the password UTF-8 byte boundaries", () => {
  assert.equal(validatePassword("a".repeat(12)), true);
  assert.equal(validatePassword("a".repeat(72)), true);
  assert.equal(validatePassword("a".repeat(11)), false);
  assert.equal(validatePassword("a".repeat(73)), false);
  assert.equal(validatePassword("é".repeat(6)), true);
  assert.equal(validatePassword("é".repeat(37)), false);
  assert.equal(validatePassword(undefined), false);
});

test("accepts only the exact staging database target", () => {
  assert.equal(validateTarget(STAGING_ENV), true);
  for (const key of Object.keys(STAGING_ENV)) {
    assert.equal(validateTarget({ ...STAGING_ENV, [key]: "other" }), false);
  }
});

test("normalizes valid target ADMIN usernames and rejects invalid ones", () => {
  assert.equal(normalizeUsername("  Admin.User_1  "), "admin.user_1");
  assert.equal(normalizeUsername("ab"), null);
  assert.equal(normalizeUsername("bad name"), null);
});

test("updates only the selected ADMIN and revokes sessions in one transaction", async () => {
  const calls = [];
  const passwordHash = await bcrypt.hash("test-only-password", 4);
  const client = {
    async query(sql, values) {
      calls.push({ sql, values });
      if (sql.includes("SELECT id") && sql.includes("FROM public.staff_users")) {
        return { rows: [{ id: 17 }] };
      }
      if (sql.includes("UPDATE public.staff_users")) return { rowCount: 1, rows: [] };
      return { rowCount: 2, rows: [] };
    },
    release() {},
  };
  const pool = { async connect() { return client; } };
  const hashSpy = bcrypt.hash;
  bcrypt.hash = async (value, rounds) => {
    assert.equal(value, "test-only-password");
    assert.equal(rounds, 12);
    return passwordHash;
  };

  try {
    await resetAdminPassword({
      pool,
      password: "test-only-password",
      username: "admin",
    });
  } finally {
    bcrypt.hash = hashSpy;
  }

  assert.equal(calls[0].sql, "BEGIN");
  assert.match(calls[1].sql, /pg_advisory_xact_lock/);
  assert.match(calls[2].sql, /role = 'ADMIN'.*FOR UPDATE/s);
  assert.match(calls[3].sql, /UPDATE public\.staff_users/);
  assert.match(calls[4].sql, /UPDATE public\.staff_sessions/);
  assert.match(calls[4].sql, /revoked_at IS NULL/);
  assert.equal(calls[5].sql, "COMMIT");
  assert.deepEqual(calls[3].values, [17, passwordHash]);
});

test("rolls back when the target ADMIN account is missing", async () => {
  const calls = [];
  const client = {
    async query(sql) {
      calls.push(sql);
      if (sql.includes("SELECT id") && sql.includes("FROM public.staff_users")) {
        return { rows: [] };
      }
      return { rows: [] };
    },
    release() {},
  };

  await assert.rejects(
    resetAdminPassword({ pool: { async connect() { return client; } }, password: "test-only-password", username: "admin" }),
    /specified ADMIN account was not found/,
  );
  assert.equal(calls.at(-1), "ROLLBACK");
});
