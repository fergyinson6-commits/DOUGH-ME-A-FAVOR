"use strict";

const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const http = require("node:http");
const { test } = require("node:test");

const { createApp } = require("../server");
const {
  EXPECTED_INTEGRATION_USER,
} = require("../erpnext/service");

function createMockPool() {
  const sessions = new Map();

  return {
    sessions,
    async query(sql, values = []) {
      if (sql.includes("FROM public.staff_sessions AS s")) {
        const session = sessions.get(values[0]);
        return { rows: session ? [session] : [] };
      }

      throw new Error("Unexpected database query in ERPNext tests.");
    },
  };
}

function createStaffCookie(pool, role) {
  const token = crypto.randomBytes(32).toString("base64url");
  const tokenHash = crypto.createHash("sha256").update(token).digest("hex");

  pool.sessions.set(tokenHash, {
    id: role === "ADMIN" ? 1 : 2,
    username: `${role.toLowerCase()}.test`,
    display_name: `Test ${role}`,
    role,
    token_hash: tokenHash,
    expires_at: new Date(Date.now() + 60_000),
  });

  return `dmf_staff_session=${token}`;
}

async function startApp({
  erpNextClient,
  envOverrides = {},
} = {}) {
  const pool = createMockPool();

  const app = createApp({
    pool,
    env: {
      NODE_ENV: "test",
      ...envOverrides,
    },
    erpNextClient,
  });

  const server = http.createServer(app);

  await new Promise((resolve, reject) => {
    server.once("listening", resolve);
    server.once("error", reject);
    server.listen(0, "127.0.0.1");
  });

  return {
    pool,
    server,
    baseUrl: `http://127.0.0.1:${server.address().port}`,
  };
}

async function closeServer(server) {
  await new Promise((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
}

async function requestConnection(baseUrl, cookie) {
  const headers = {};
  if (cookie) headers.Cookie = cookie;

  return fetch(`${baseUrl}/api/admin/erpnext/connection`, {
    method: "GET",
    headers,
  });
}

test("ERPNext connection endpoint requires authentication", async (t) => {
  const context = await startApp({
    erpNextClient: {
      async getLoggedInUser() {
        throw new Error("Should not be called.");
      },
    },
  });
  t.after(() => closeServer(context.server));

  const response = await requestConnection(context.baseUrl);

  assert.equal(response.status, 401);
  const body = await response.json();
  assert.equal(body.message, "Authentication required.");
});

test("ERPNext connection endpoint denies CASHIER access", async (t) => {
  const context = await startApp({
    erpNextClient: {
      async getLoggedInUser() {
        throw new Error("Should not be called.");
      },
    },
  });
  t.after(() => closeServer(context.server));

  const cookie = createStaffCookie(context.pool, "CASHIER");
  const response = await requestConnection(context.baseUrl, cookie);

  assert.equal(response.status, 403);
  const body = await response.json();
  assert.equal(body.message, "Insufficient permissions.");
});

test("ADMIN can verify the expected ERPNext integration identity", async (t) => {
  let calls = 0;

  const context = await startApp({
    erpNextClient: {
      async getLoggedInUser() {
        calls += 1;
        return EXPECTED_INTEGRATION_USER;
      },
    },
  });
  t.after(() => closeServer(context.server));

  const cookie = createStaffCookie(context.pool, "ADMIN");
  const response = await requestConnection(context.baseUrl, cookie);
  const body = await response.json();

  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(body.status, "success");
  assert.equal(body.connected, true);
  assert.equal(body.authenticatedAs, EXPECTED_INTEGRATION_USER);
  assert.equal(calls, 1);
});

test("endpoint rejects an unexpected ERPNext identity", async (t) => {
  const context = await startApp({
    erpNextClient: {
      async getLoggedInUser() {
        return "unexpected@example.test";
      },
    },
  });
  t.after(() => closeServer(context.server));

  const cookie = createStaffCookie(context.pool, "ADMIN");
  const response = await requestConnection(context.baseUrl, cookie);
  const body = await response.json();

  assert.equal(response.status, 502);
  assert.equal(body.status, "error");
  assert.equal(body.connected, false);
  assert.equal(
    body.message,
    "ERPNext integration account verification failed.",
  );
  assert.equal(JSON.stringify(body).includes("unexpected@example.test"), false);
});

test("endpoint handles missing ERPNext configuration safely", async (t) => {
  const context = await startApp();
  t.after(() => closeServer(context.server));

  const cookie = createStaffCookie(context.pool, "ADMIN");
  const response = await requestConnection(context.baseUrl, cookie);
  const body = await response.json();

  assert.equal(response.status, 503);
  assert.equal(body.status, "error");
  assert.equal(body.connected, false);
  assert.equal(body.message, "ERPNext connection is unavailable.");
  assert.equal(JSON.stringify(body).includes("test-api-secret"), false);
});
