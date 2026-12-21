"use strict";

const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const os = require("node:os");
const path = require("node:path");
const { test } = require("node:test");
const { startKdsStagingServer } = require("../start-kds-staging");

const originalDotenvPath = process.env.DOTENV_CONFIG_PATH;
process.env.DOTENV_CONFIG_PATH = path.join(
  os.tmpdir(),
  `dmf-kds-no-env-${crypto.randomUUID()}`,
);
const { createApp, createKdsLocalRequestGuard } = require("../server");
if (originalDotenvPath === undefined) {
  delete process.env.DOTENV_CONFIG_PATH;
} else {
  process.env.DOTENV_CONFIG_PATH = originalDotenvPath;
}

const LOCAL_KDS_ORIGIN = "http://127.0.0.1:4179";
const LOCAL_KDS_ORIGINS = [
  LOCAL_KDS_ORIGIN,
  "http://127.0.0.1:5500",
];

function makeStagingConfig(overrides = {}) {
  return {
    DB_HOST: "127.0.0.1",
    DB_PORT: "5433",
    DB_NAME: "dmf_test",
    DB_USER: "dmf_test",
    DB_PASSWORD: "mock-only-value",
    PORT: "3000",
    HOST: "0.0.0.0",
    NODE_ENV: "production",
    CORS_ORIGINS: "http://cashier.test",
    ...overrides,
  };
}

function createMockPool() {
  const updates = [];
  return {
    updates,
    async query(sql, values) {
      if (!sql.includes("UPDATE public.orders") || !sql.includes("SET order_status = $1")) {
        throw new Error("Unexpected mocked KDS query.");
      }
      updates.push({ sql, values });
      return {
        rows: [{
          display_order_date: values[1],
          display_order_number: Number(values[2]),
          order_status: values[0],
        }],
        rowCount: 1,
      };
    },
  };
}

function sendStatusUpdate(port, {
  origin = LOCAL_KDS_ORIGIN,
  forwardedHeaders = {},
  expectedStatus = "PENDING",
  nextStatus = "PREPARING",
  date = "2026-12-05",
  number = "004",
} = {}) {
  return fetch(`http://127.0.0.1:${port}/api/kitchen/orders/${date}/${number}/status`, {
    method: "PATCH",
    headers: {
      Origin: origin,
      "Content-Type": "application/json",
      "X-KDS-Action": "status-transition",
      ...forwardedHeaders,
    },
    body: JSON.stringify({
      expected_status: expectedStatus,
      next_status: nextStatus,
    }),
  });
}

async function listen(server) {
  await new Promise((resolve, reject) => {
    server.once("listening", resolve);
    server.once("error", reject);
  });
}

async function close(server) {
  await new Promise((resolve, reject) =>
    server.close((error) => error ? reject(error) : resolve()));
}

test("local KDS launcher enables writes only on its loopback development listener", async () => {
  const env = {};
  const pool = createMockPool();
  let appEnvironment;
  const server = startKdsStagingServer({
    env,
    loadConfig: () => makeStagingConfig(),
    loadServer: () => ({
      createApp(options) {
        appEnvironment = options.env;
        return createApp({ ...options, pool });
      },
    }),
    listenPort: 0,
  });

  try {
    await listen(server);
    assert.equal(server.address().address, "127.0.0.1");
    assert.equal(appEnvironment.NODE_ENV, "development");
    assert.equal(appEnvironment.KDS_LOCAL_WRITES_ENABLED, "true");
    assert.equal(appEnvironment.KDS_WRITE_ORIGINS, LOCAL_KDS_ORIGINS.join(","));
    assert.equal(appEnvironment.HOST, "127.0.0.1");
    assert.equal(appEnvironment.PORT, "3001");
    assert.equal(appEnvironment.CORS_ORIGINS, [
      "http://cashier.test",
      ...LOCAL_KDS_ORIGINS,
    ].join(","));

    const response = await sendStatusUpdate(server.address().port);
    const result = await response.json();
    assert.equal(response.status, 200);
    assert.deepEqual(result, {
      status: "success",
      order: {
        display_order_date: "2026-12-05",
        display_order_number: "004",
        order_status: "PREPARING",
      },
    });
    assert.equal(pool.updates.length, 1);
    const update = pool.updates[0];
    assert.match(update.sql, /CURRENT_TIMESTAMP AT TIME ZONE 'Asia\/Manila'/);
    assert.match(update.sql, /UPPER\(BTRIM\(payment_status\)\)\s*=\s*'PAID'/);
    assert.match(update.sql, /order_status\s*=\s*\$4/);
    assert.deepEqual(update.values, ["PREPARING", "2026-12-05", 4, "PENDING"]);
  } finally {
    await close(server);
  }
});

test("local KDS writes reject untrusted origins, forwarded requests, and invalid transitions", async () => {
  const pool = createMockPool();
  const server = startKdsStagingServer({
    env: {},
    loadConfig: () => makeStagingConfig(),
    loadServer: () => ({ createApp: (options) => createApp({ ...options, pool }) }),
    listenPort: 0,
  });

  try {
    await listen(server);
    const untrustedOrigin = await sendStatusUpdate(server.address().port, {
      origin: "http://127.0.0.1:8443",
    });
    assert.equal(untrustedOrigin.status, 403);
    assert.equal((await untrustedOrigin.json()).code, "KDS_ORIGIN_NOT_ALLOWED");

    const forwardedRequest = await sendStatusUpdate(server.address().port, {
      forwardedHeaders: { "X-Forwarded-Port": "8443" },
    });
    assert.equal(forwardedRequest.status, 403);
    assert.equal((await forwardedRequest.json()).code, "KDS_LOCAL_CONNECTION_REQUIRED");

    const invalidTransition = await sendStatusUpdate(server.address().port, {
      expectedStatus: "PENDING",
      nextStatus: "READY",
    });
    assert.equal(invalidTransition.status, 400);
    assert.equal((await invalidTransition.json()).code, "INVALID_STATUS_TRANSITION");
    assert.equal(pool.updates.length, 0);
  } finally {
    await close(server);
  }
});

test("local request guard rejects a client connected from a non-loopback address", () => {
  const guard = createKdsLocalRequestGuard(new Set([LOCAL_KDS_ORIGIN]));
  let statusCode;
  let nextCalled = false;
  const response = {
    status(code) {
      statusCode = code;
      return this;
    },
    json(payload) {
      this.payload = payload;
      return this;
    },
  };

  guard({
    socket: { remoteAddress: "192.0.2.10" },
    get: (name) => name === "Origin" ? LOCAL_KDS_ORIGIN : null,
  }, response, () => { nextCalled = true; });

  assert.equal(statusCode, 403);
  assert.equal(response.payload.code, "KDS_LOCAL_CONNECTION_REQUIRED");
  assert.equal(nextCalled, false);

  statusCode = undefined;
  nextCalled = false;
  guard({
    socket: { remoteAddress: "127.0.0.1" },
    get: (name) => name === "Host"
      ? "127.0.0.1:8443"
      : name === "Origin"
        ? LOCAL_KDS_ORIGIN
        : null,
  }, response, () => { nextCalled = true; });
  assert.equal(statusCode, 403);
  assert.equal(response.payload.code, "KDS_LOCAL_CONNECTION_REQUIRED");
  assert.equal(nextCalled, false);
});

test("startup refuses local writes outside development or on non-loopback binds", () => {
  const pool = createMockPool();
  assert.throws(() => createApp({
    pool,
    env: {
      NODE_ENV: "production",
      HOST: "127.0.0.1",
      CORS_ORIGINS: LOCAL_KDS_ORIGIN,
      TRUSTED_PROXY: "127.0.0.1",
      KDS_LOCAL_WRITES_ENABLED: "true",
    },
  }), /allowed only in development/);
  assert.throws(() => createApp({
    pool,
    env: {
      NODE_ENV: "development",
      HOST: "0.0.0.0",
      KDS_LOCAL_WRITES_ENABLED: "true",
    },
  }), /requires HOST to be a loopback address/);
  assert.throws(() => createApp({
    pool,
    env: {
      NODE_ENV: "development",
      HOST: "127.0.0.1",
      KDS_LOCAL_WRITES_ENABLED: "true",
      KDS_WRITE_ORIGINS: "https://127.0.0.1:8443",
    },
  }), /excluding port 8443/);
});
