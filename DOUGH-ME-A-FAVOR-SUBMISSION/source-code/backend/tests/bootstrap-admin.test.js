const assert = require("node:assert/strict");
const { test } = require("node:test");
const { bootstrapAdmin, main } = require("../bootstrap-admin");

const VALID_ENV = {
  DB_HOST: "dmf-postgres",
  DB_PORT: "5432",
  DB_NAME: "dmf_kiosk",
  DMF_BOOTSTRAP_ADMIN_USERNAME: "  Admin.One ",
  DMF_BOOTSTRAP_ADMIN_PASSWORD: "test-only-password",
  DMF_BOOTSTRAP_ADMIN_DISPLAY_NAME: "  Test Admin ",
};

const VALID_IDENTITY = {
  database_name: "dmf_kiosk",
  server_port: "5432",
  server_address: "172.30.0.4",
};

function createHarness({
  poolOptions = {
    host: "dmf-postgres",
    port: "5432",
    database: "dmf_kiosk",
  },
  identity = VALID_IDENTITY,
  identityResult,
  identityError,
  connectError,
  admins = [],
  insertError,
} = {}) {
  const calls = [];
  const insertedValues = [];
  const hashCalls = [];
  let connectCount = 0;
  let releaseCount = 0;

  const client = {
    async query(sql, values) {
      const statement = sql.trim();
      calls.push({ statement, values });

      if (statement.includes("current_database()")) {
        if (identityError) throw identityError;
        return identityResult ?? { rows: [identity] };
      }
      if (statement === "BEGIN" || statement === "COMMIT" || statement === "ROLLBACK") {
        return { rows: [], rowCount: 0 };
      }
      if (statement.includes("pg_advisory_xact_lock")) {
        return { rows: [], rowCount: 1 };
      }
      if (statement.includes("SELECT id FROM public.staff_users")) {
        return { rows: admins };
      }
      if (statement.includes("INSERT INTO public.staff_users")) {
        if (insertError) throw insertError;
        insertedValues.push(values);
        return { rows: [], rowCount: 1 };
      }

      throw new Error("Unexpected query in bootstrap test.");
    },
    release() {
      releaseCount += 1;
    },
  };

  return {
    calls,
    client,
    hashCalls,
    insertedValues,
    pool: {
      options: poolOptions,
      async connect() {
        connectCount += 1;
        if (connectError) throw connectError;
        return client;
      },
    },
    get connectCount() {
      return connectCount;
    },
    get releaseCount() {
      return releaseCount;
    },
    bcrypt: {
      async hash(password, rounds) {
        hashCalls.push({ password, rounds });
        return "synthetic-bcrypt-hash";
      },
    },
  };
}

test("accepts the approved Kong database identity before creating the first admin", async () => {
  const harness = createHarness();

  await bootstrapAdmin({ pool: harness.pool, bcrypt: harness.bcrypt, env: VALID_ENV });

  const statements = harness.calls.map(({ statement }) => statement);
  assert.match(statements[0], /SELECT current_database\(\)/);
  assert.match(statements[0], /inet_server_port\(\)/);
  assert.match(statements[0], /inet_server_addr\(\)/);
  assert.equal(statements[1], "BEGIN");
  assert.match(statements[2], /pg_advisory_xact_lock/);
  assert.match(statements[3], /SELECT id FROM public\.staff_users/);
  assert.match(statements[4], /INSERT INTO public\.staff_users/);
  assert.equal(statements[5], "COMMIT");
  assert.equal(harness.insertedValues.length, 1);
  assert.deepEqual(harness.insertedValues[0], [
    "admin.one",
    "Test Admin",
    "synthetic-bcrypt-hash",
  ]);
  assert.deepEqual(harness.hashCalls, [{
    password: VALID_ENV.DMF_BOOTSTRAP_ADMIN_PASSWORD,
    rounds: 12,
  }]);
  assert.equal(harness.releaseCount, 1);
  assert.doesNotMatch(JSON.stringify(harness.calls), /test-only-password/);
});

test("accepts a valid IPv6 PostgreSQL server address", async () => {
  const harness = createHarness({
    identity: { ...VALID_IDENTITY, server_address: "2001:db8::1" },
  });

  await bootstrapAdmin({ pool: harness.pool, bcrypt: harness.bcrypt, env: VALID_ENV });

  assert.equal(harness.insertedValues.length, 1);
});

test("rejects a configured dmf_test database before connecting", async () => {
  const harness = createHarness();

  await assert.rejects(
    bootstrapAdmin({
      pool: harness.pool,
      bcrypt: harness.bcrypt,
      env: { ...VALID_ENV, DB_NAME: "dmf_test" },
    }),
    /DB_NAME must be dmf_kiosk/,
  );
  assert.equal(harness.connectCount, 0);
  assert.equal(harness.insertedValues.length, 0);
});

test("rejects localhost and unexpected configured database hosts before connecting", async () => {
  for (const DB_HOST of ["127.0.0.1", "localhost", "unexpected-postgres"]) {
    const harness = createHarness();
    await assert.rejects(
      bootstrapAdmin({
        pool: harness.pool,
        bcrypt: harness.bcrypt,
        env: { ...VALID_ENV, DB_HOST },
      }),
      /DB_HOST must be dmf-postgres/,
    );
    assert.equal(harness.connectCount, 0);
    assert.equal(harness.insertedValues.length, 0);
  }
});

test("rejects a configured port other than 5432 before connecting", async () => {
  const harness = createHarness();

  await assert.rejects(
    bootstrapAdmin({
      pool: harness.pool,
      bcrypt: harness.bcrypt,
      env: { ...VALID_ENV, DB_PORT: "5433" },
    }),
    /DB_PORT must be 5432/,
  );
  assert.equal(harness.connectCount, 0);
  assert.equal(harness.insertedValues.length, 0);
});

test("rejects a pool whose target differs from the approved environment", async () => {
  const mismatchedPoolOptions = [
    { host: "127.0.0.1", port: "5432", database: "dmf_kiosk" },
    { host: "dmf-postgres", port: "5432", database: "dmf_test" },
    { host: "dmf-postgres", port: "5433", database: "dmf_kiosk" },
    null,
  ];

  for (const poolOptions of mismatchedPoolOptions) {
    const harness = createHarness({ poolOptions });
    await assert.rejects(
      bootstrapAdmin({ pool: harness.pool, bcrypt: harness.bcrypt, env: VALID_ENV }),
      /connection pool must target dmf-postgres:5432\/dmf_kiosk/,
    );
    assert.equal(harness.connectCount, 0);
    assert.equal(harness.insertedValues.length, 0);
  }
});

test("rejects missing configured database identity fields before connecting", async () => {
  for (const field of ["DB_NAME", "DB_HOST", "DB_PORT"]) {
    const harness = createHarness();
    await assert.rejects(
      bootstrapAdmin({
        pool: harness.pool,
        bcrypt: harness.bcrypt,
        env: { ...VALID_ENV, [field]: undefined },
      }),
      /Admin bootstrap refused/,
    );
    assert.equal(harness.connectCount, 0);
    assert.equal(harness.insertedValues.length, 0);
  }
});

test("rejects a connected dmf_test database before starting a transaction", async () => {
  const harness = createHarness({
    identity: { ...VALID_IDENTITY, database_name: "dmf_test" },
  });

  await assert.rejects(
    bootstrapAdmin({ pool: harness.pool, bcrypt: harness.bcrypt, env: VALID_ENV }),
    /Connected PostgreSQL identity does not match/,
  );
  assert.equal(harness.calls.length, 1);
  assert.equal(harness.calls[0].statement.includes("current_database()"), true);
  assert.equal(harness.calls.some(({ statement }) => statement === "BEGIN"), false);
  assert.equal(harness.insertedValues.length, 0);
  assert.equal(harness.releaseCount, 1);
});

test("rejects missing or incomplete connected database identity information", async () => {
  const incompleteResults = [
    { rows: [] },
    { rows: [{ database_name: "dmf_kiosk" }] },
    {
      rows: [{
        database_name: "dmf_kiosk",
        server_port: "5432",
        server_address: null,
      }],
    },
    {
      rows: [{
        database_name: "dmf_kiosk",
        server_port: "5432",
        server_address: " ",
      }],
    },
    {
      rows: [{
        database_name: "dmf_kiosk",
        server_port: "5432",
        server_address: "not-an-ip",
      }],
    },
    {
      rows: [{
        database_name: "dmf_kiosk",
        server_port: "5432",
        server_address: "999.999.999.999",
      }],
    },
    {
      rows: [{
        database_name: "dmf_kiosk",
        server_port: "5433",
        server_address: "172.30.0.4",
      }],
    },
  ];

  for (const identityResult of incompleteResults) {
    const harness = createHarness({ identityResult });
    await assert.rejects(
      bootstrapAdmin({ pool: harness.pool, bcrypt: harness.bcrypt, env: VALID_ENV }),
      /Connected PostgreSQL identity does not match/,
    );
    assert.equal(harness.calls.some(({ statement }) => statement === "BEGIN"), false);
    assert.equal(harness.insertedValues.length, 0);
    assert.equal(harness.releaseCount, 1);
  }
});

test("uses a non-sensitive error if the connected database identity cannot be queried", async () => {
  const harness = createHarness({
    identityError: new Error("synthetic database detail"),
  });

  await assert.rejects(
    bootstrapAdmin({ pool: harness.pool, bcrypt: harness.bcrypt, env: VALID_ENV }),
    (error) => {
      assert.match(error.message, /Unable to verify the connected PostgreSQL identity/);
      assert.doesNotMatch(error.message, /synthetic database detail/);
      return true;
    },
  );
  assert.equal(harness.calls.some(({ statement }) => statement === "BEGIN"), false);
  assert.equal(harness.insertedValues.length, 0);
});

test("rejects a PostgreSQL connection failure without issuing SQL or exposing details", async () => {
  const harness = createHarness({
    connectError: new Error("synthetic secret-bearing connection detail"),
  });

  await assert.rejects(
    bootstrapAdmin({ pool: harness.pool, bcrypt: harness.bcrypt, env: VALID_ENV }),
    (error) => {
      assert.match(error.message, /Unable to connect to the approved PostgreSQL service/);
      assert.doesNotMatch(error.message, /synthetic secret-bearing connection detail/);
      return true;
    },
  );
  assert.equal(harness.connectCount, 1);
  assert.equal(harness.calls.length, 0);
  assert.equal(harness.calls.some(({ statement }) => statement === "BEGIN"), false);
  assert.equal(
    harness.calls.some(({ statement }) => statement.includes("pg_advisory_xact_lock")),
    false,
  );
  assert.equal(
    harness.calls.some(({ statement }) => statement.includes("INSERT INTO public.staff_users")),
    false,
  );
  assert.equal(harness.insertedValues.length, 0);
});

test("validates bootstrap credentials before connecting", async () => {
  const invalidInputs = [
    { DMF_BOOTSTRAP_ADMIN_USERNAME: "ab" },
    { DMF_BOOTSTRAP_ADMIN_USERNAME: "invalid username" },
    { DMF_BOOTSTRAP_ADMIN_PASSWORD: "short" },
    { DMF_BOOTSTRAP_ADMIN_PASSWORD: "x".repeat(73) },
    { DMF_BOOTSTRAP_ADMIN_DISPLAY_NAME: " " },
    { DMF_BOOTSTRAP_ADMIN_DISPLAY_NAME: "x".repeat(101) },
  ];

  for (const invalidInput of invalidInputs) {
    const harness = createHarness();
    await assert.rejects(
      bootstrapAdmin({
        pool: harness.pool,
        bcrypt: harness.bcrypt,
        env: { ...VALID_ENV, ...invalidInput },
      }),
      /Provide a valid bootstrap username/,
    );
    assert.equal(harness.connectCount, 0);
  }
});

test("refuses an existing admin and rolls back without inserting another", async () => {
  const harness = createHarness({ admins: [{ id: 1 }] });

  await assert.rejects(
    bootstrapAdmin({ pool: harness.pool, bcrypt: harness.bcrypt, env: VALID_ENV }),
    /An admin account already exists/,
  );
  assert.equal(harness.insertedValues.length, 0);
  assert.equal(harness.calls.at(-1).statement, "ROLLBACK");
  assert.equal(harness.releaseCount, 1);
});

test("rolls back a failed admin insert", async () => {
  const harness = createHarness({ insertError: new Error("synthetic insert failure") });

  await assert.rejects(
    bootstrapAdmin({ pool: harness.pool, bcrypt: harness.bcrypt, env: VALID_ENV }),
    /synthetic insert failure/,
  );
  assert.equal(harness.calls.at(-1).statement, "ROLLBACK");
  assert.equal(harness.releaseCount, 1);
});

test("normal entry-point wiring loads environment, creates the pool, and delegates to the guarded bootstrap", async () => {
  const harness = createHarness();
  const events = [];
  const pool = {
    ...harness.pool,
    async end() {
      events.push("pool.end");
    },
  };

  await main({
    loadEnvironment() {
      events.push("load-environment");
    },
    createPool() {
      events.push("create-pool");
      return pool;
    },
    bcrypt: harness.bcrypt,
    env: VALID_ENV,
    log(message) {
      events.push(message);
    },
  });

  assert.deepEqual(events, [
    "load-environment",
    "create-pool",
    "Initial admin account created.",
    "pool.end",
  ]);
  assert.match(harness.calls[0].statement, /current_database\(\)/);
  assert.equal(harness.calls.some(({ statement }) => statement === "BEGIN"), true);
});
