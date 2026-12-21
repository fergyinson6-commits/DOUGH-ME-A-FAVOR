"use strict";

const assert = require("node:assert/strict");
const { test } = require("node:test");
const { createApp, startErpNextExportWorker } = require("../server");

function validEnv(overrides = {}) {
  return {
    ERPNEXT_POS_INVOICE_EXPORT_ENABLED: "true",
    ERPNEXT_POS_INVOICE_EXPORT_WORKER_ENABLED: "true",
    ERPNEXT_BASE_URL: "https://erp.example.test",
    ERPNEXT_API_KEY: "test-key",
    ERPNEXT_API_SECRET: "test-secret",
    ...overrides,
  };
}

test("production export runner is disabled unless explicitly enabled", () => {
  let factoryCalls = 0;
  const runner = startErpNextExportWorker({
    env: {},
    createWorker() {
      factoryCalls += 1;
      throw new Error("must not construct worker");
    },
  });

  assert.equal(runner.enabled, false);
  runner.stop();
  assert.equal(factoryCalls, 0);
});

test("runner requires enqueue and worker flags together", () => {
  assert.throws(
    () => startErpNextExportWorker({
      env: validEnv({ ERPNEXT_POS_INVOICE_EXPORT_ENABLED: "false" }),
    }),
    /requires ERPNEXT_POS_INVOICE_EXPORT_ENABLED=true/,
  );
});

test("runner requires ERPNext credentials before starting", () => {
  assert.throws(
    () => startErpNextExportWorker({
      env: validEnv({ ERPNEXT_API_SECRET: "" }),
    }),
    /complete ERPNext API configuration/,
  );
});

test("runner validates its polling interval", () => {
  assert.throws(
    () => startErpNextExportWorker({
      env: validEnv(),
      intervalMs: 10,
    }),
    /interval is invalid/,
  );
});

test("enabled runner schedules queue work and clears its timer on stop", async () => {
  const scheduled = [];
  const cleared = [];
  const calls = [];
  const runner = startErpNextExportWorker({
    env: validEnv(),
    intervalMs: 1000,
    createWorker(options) {
      assert.equal(options.env.ERPNEXT_POS_INVOICE_EXPORT_WORKER_ENABLED, "true");
      return {
        async processNextExport() {
          calls.push("processed");
        },
      };
    },
    setTimeoutImpl(callback, delay) {
      const handle = { callback, delay };
      scheduled.push(handle);
      return handle;
    },
    clearTimeoutImpl(handle) {
      cleared.push(handle);
    },
  });

  assert.equal(runner.enabled, true);
  assert.equal(scheduled[0].delay, 0);
  await scheduled[0].callback();
  assert.deepEqual(calls, ["processed"]);
  assert.equal(scheduled[1].delay, 1000);

  runner.stop();
  assert.deepEqual(cleared, [scheduled[1]]);
});

test("app rejects invalid export worker flags and unsafe worker-only activation", () => {
  assert.throws(
    () => createApp({
      pool: {},
      env: {
        NODE_ENV: "test",
        ERPNEXT_POS_INVOICE_EXPORT_WORKER_ENABLED: "yes",
      },
    }),
    /ERPNEXT_POS_INVOICE_EXPORT_WORKER_ENABLED must be set to true or false/,
  );

  assert.throws(
    () => createApp({
      pool: {},
      env: {
        NODE_ENV: "test",
        ERPNEXT_POS_INVOICE_EXPORT_ENABLED: "false",
        ERPNEXT_POS_INVOICE_EXPORT_WORKER_ENABLED: "true",
      },
    }),
    /requires ERPNEXT_POS_INVOICE_EXPORT_ENABLED=true/,
  );
});
