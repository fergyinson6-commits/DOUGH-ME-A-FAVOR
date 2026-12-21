"use strict";

const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { test } = require("node:test");

const originalDotenvPath = process.env.DOTENV_CONFIG_PATH;
process.env.DOTENV_CONFIG_PATH = path.join(
  os.tmpdir(),
  `dmf-kds-kong-no-env-${crypto.randomUUID()}`,
);
const { createApp } = require("../server");
if (originalDotenvPath === undefined) {
  delete process.env.DOTENV_CONFIG_PATH;
} else {
  process.env.DOTENV_CONFIG_PATH = originalDotenvPath;
}

const KDS_ORIGIN = "https://localhost:8443";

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

async function startKongApp(envOverrides = {}) {
  const pool = createMockPool();
  const app = createApp({
    pool,
    env: {
      NODE_ENV: "production",
      HOST: "0.0.0.0",
      CORS_ORIGINS: KDS_ORIGIN,
      TRUSTED_PROXY: "127.0.0.1",
      KDS_KONG_WRITES_ENABLED: "true",
      KDS_KONG_PROXY_IP: "127.0.0.1",
      ...envOverrides,
    },
  });
  const server = http.createServer(app);
  await new Promise((resolve, reject) => {
    server.once("listening", resolve);
    server.once("error", reject);
    server.listen(0, "127.0.0.1");
  });
  return { pool, port: server.address().port, server };
}

async function closeServer(server) {
  await new Promise((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
}

function statusRequest(port, {
  origin = KDS_ORIGIN,
  forwardedProto = "https",
  action = "status-transition",
  expectedStatus = "PENDING",
  nextStatus = "PREPARING",
} = {}) {
  const headers = {
    Origin: origin,
    "Content-Type": "application/json",
  };
  if (forwardedProto) headers["X-Forwarded-Proto"] = forwardedProto;
  if (action !== null) headers["X-KDS-Action"] = action;
  return fetch(
    `http://127.0.0.1:${port}/api/kitchen/orders/2026-12-05/004/status`,
    {
      method: "PATCH",
      headers,
      body: JSON.stringify({
        expected_status: expectedStatus,
        next_status: nextStatus,
      }),
    },
  );
}

test("Kong KDS write mode accepts only a trusted HTTPS gateway request and returns its confirmed status", async () => {
  const { pool, port, server } = await startKongApp();
  try {
    const response = await statusRequest(port);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {
      status: "success",
      order: {
        display_order_date: "2026-12-05",
        display_order_number: "004",
        order_status: "PREPARING",
      },
    });
    assert.equal(pool.updates.length, 1);
    assert.match(pool.updates[0].sql, /UPPER\(BTRIM\(payment_status\)\)\s*=\s*'PAID'/);
    assert.match(pool.updates[0].sql, /order_status\s*=\s*\$4/);
  } finally {
    await closeServer(server);
  }
});

test("Kong KDS write mode rejects untrusted peers, origins, transport, and action headers", async () => {
  const { pool, port, server } = await startKongApp({
    TRUSTED_PROXY: "127.0.0.1,192.0.2.10",
    KDS_KONG_PROXY_IP: "192.0.2.10",
  });
  try {
    const wrongPeer = await statusRequest(port);
    assert.equal(wrongPeer.status, 403);
    assert.equal((await wrongPeer.json()).code, "KDS_KONG_CONNECTION_REQUIRED");

    const wrongOrigin = await statusRequest(port, {
      origin: "https://untrusted.invalid",
    });
    assert.equal(wrongOrigin.status, 403);

    const insecure = await statusRequest(port, { forwardedProto: "http" });
    assert.equal(insecure.status, 403);
    assert.match((await insecure.json()).message, /HTTPS is required/);

    assert.equal(pool.updates.length, 0);
  } finally {
    await closeServer(server);
  }
});

test("Kong CORS preflight allows the KDS PATCH headers only for configured origins", async () => {
  const { port, server } = await startKongApp();
  try {
    const allowed = await fetch(`http://127.0.0.1:${port}/api/kitchen/orders`, {
      method: "OPTIONS",
      headers: {
        Origin: KDS_ORIGIN,
        "Access-Control-Request-Method": "PATCH",
        "Access-Control-Request-Headers": "content-type,x-kds-action",
      },
    });
    assert.equal(allowed.status, 204);
    assert.equal(allowed.headers.get("access-control-allow-origin"), KDS_ORIGIN);
    assert.match(allowed.headers.get("access-control-allow-methods"), /PATCH/i);
    assert.match(allowed.headers.get("access-control-allow-headers"), /X-KDS-Action/i);

    const denied = await fetch(`http://127.0.0.1:${port}/api/kitchen/orders`, {
      method: "OPTIONS",
      headers: {
        Origin: "https://untrusted.invalid",
        "Access-Control-Request-Method": "PATCH",
        "Access-Control-Request-Headers": "content-type,x-kds-action",
      },
    });
    assert.equal(denied.headers.get("access-control-allow-origin"), null);
  } finally {
    await closeServer(server);
  }
});

test("Kong routes PATCH and OPTIONS to the private backend and scopes KDS writes to its deployment", () => {
  const root = path.join(__dirname, "..", "..");
  const kongConfig = fs.readFileSync(path.join(root, "kong", "kong.yml"), "utf8");
  const composeConfig = fs.readFileSync(path.join(root, "compose.kong.yaml"), "utf8");
  assert.match(
    kongConfig,
    /name: api[\s\S]*?paths:\s*-\s*\/api[\s\S]*?methods:\s*-\s*GET[\s\S]*?-\s*POST[\s\S]*?-\s*PATCH[\s\S]*?-\s*OPTIONS/,
  );
  assert.match(composeConfig, /KDS_KONG_WRITES_ENABLED:\s*"true"/);
  assert.match(composeConfig, /TRUSTED_PROXY:\s*172\.30\.0\.2,172\.18\.0\.1/);
  assert.match(composeConfig, /KDS_KONG_PROXY_IP:\s*172\.30\.0\.2/);
  assert.match(composeConfig, /0\.0\.0\.0:8443:8443/);
});

test("Kong KDS write mode requires the configured action header", async () => {
  const { pool, port, server } = await startKongApp();
  try {
    const response = await statusRequest(port, { action: null });
    assert.equal(response.status, 400);
    assert.equal((await response.json()).code, "KDS_ACTION_HEADER_REQUIRED");
    assert.equal(pool.updates.length, 0);
  } finally {
    await closeServer(server);
  }
});

test("Kong KDS write mode fails closed outside production or without its trusted peer", async () => {
  await assert.rejects(startKongApp({ NODE_ENV: "development" }), /only in production/);
  assert.throws(
    () => createApp({
      pool: createMockPool(),
      env: {
        NODE_ENV: "production",
        CORS_ORIGINS: KDS_ORIGIN,
        TRUSTED_PROXY: "127.0.0.1",
        KDS_KONG_WRITES_ENABLED: "true",
        KDS_KONG_PROXY_IP: "192.0.2.10",
      },
    }),
    /listed in TRUSTED_PROXY/,
  );
});



