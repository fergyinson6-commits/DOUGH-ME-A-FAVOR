"use strict";

const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");
const {
  KDS_LOOPBACK_HOST,
  KDS_STAGING_PORT,
  startKdsStagingServer,
} = require("../start-kds-staging");

function makeStartup({ address, listenError } = {}) {
  const server = new EventEmitter();
  server.address = () => address;
  const listenArguments = {};
  let appEnvironment;

  const returnedServer = startKdsStagingServer({
    env: {},
    loadConfig: () => ({
      DB_HOST: "127.0.0.1",
      DB_PORT: "5433",
      DB_NAME: "dmf_test",
      DB_USER: "dmf_test",
      DB_PASSWORD: "mock-only-value",
      PORT: "3000",
    }),
    loadServer: () => ({
      createApp(options) {
        appEnvironment = options.env;
        return {
          listen(port, host) {
            listenArguments.port = port;
            listenArguments.host = host;
            process.nextTick(() => {
              if (listenError) {
                server.emit("error", listenError);
              } else {
                server.emit("listening");
              }
            });
            return server;
          },
        };
      },
    }),
  });

  assert.equal(returnedServer, server);
  return { server, listenArguments, appEnvironment };
}

function captureConsole(method, callback) {
  const originalMethod = console[method];
  const originalExitCode = process.exitCode;
  const messages = [];
  console[method] = (...args) => messages.push(args.join(" "));

  return Promise.resolve()
    .then(callback)
    .then(() => messages)
    .finally(() => {
      console[method] = originalMethod;
      process.exitCode = originalExitCode;
    });
}

test("KDS launcher uses port 3001 and loopback", async () => {
  const address = { address: "127.0.0.1", family: "IPv4", port: 3001 };
  const { server, listenArguments, appEnvironment } = makeStartup({ address });

  const messages = await captureConsole("log", () =>
    new Promise((resolve) => server.once("listening", resolve)));

  assert.equal(KDS_STAGING_PORT, 3001);
  assert.deepEqual(listenArguments, {
    port: KDS_STAGING_PORT,
    host: KDS_LOOPBACK_HOST,
  });
  assert.equal(appEnvironment.NODE_ENV, "development");
  assert.equal(appEnvironment.KDS_LOCAL_WRITES_ENABLED, "true");
  assert.equal(appEnvironment.HOST, "127.0.0.1");
  assert.equal(appEnvironment.PORT, "3001");
  assert.deepEqual(messages, ["Local KDS staging backend listening on 127.0.0.1:3001"]);
});

test("KDS launcher handles a null listening address without dereferencing it", async () => {
  const { server } = makeStartup({ address: null });
  const originalExitCode = process.exitCode;

  try {
    const messages = await captureConsole("error", () =>
      new Promise((resolve) => server.once("listening", resolve)));
    assert.deepEqual(messages, [
      "Local KDS staging backend startup failed: listening server did not provide a TCP address.",
    ]);
  } finally {
    process.exitCode = originalExitCode;
  }
});

test("KDS launcher rejects non-TCP listening addresses safely", async () => {
  const { server } = makeStartup({ address: "C:\\named-pipe" });

  const messages = await captureConsole("error", () =>
    new Promise((resolve) => server.once("listening", resolve)));

  assert.deepEqual(messages, [
    "Local KDS staging backend startup failed: listening server did not provide a TCP address.",
  ]);
});

test("KDS launcher reports asynchronous listen errors with their original code and message", async () => {
  const error = Object.assign(
    new Error("listen EADDRINUSE: address already in use 127.0.0.1:3001"),
    { code: "EADDRINUSE" },
  );
  const { server } = makeStartup({ listenError: error });

  const messages = await captureConsole("error", () =>
    new Promise((resolve) => server.once("error", resolve)));

  assert.deepEqual(messages, [
    "Local KDS staging backend startup failed [EADDRINUSE]: listen EADDRINUSE: address already in use 127.0.0.1:3001",
  ]);
});

test("Kitchen uses the KDS backend while Cashier remains on the normal staging port", () => {
  const workspace = path.resolve(__dirname, "../..");
  const kitchenIndex = fs.readFileSync(
    path.join(workspace, "kitchen-view", "index.html"),
    "utf8",
  );
  const cashierIndex = fs.readFileSync(
    path.join(workspace, "cashier-pos", "index.html"),
    "utf8",
  );
  const cashierApp = fs.readFileSync(
    path.join(workspace, "cashier-pos", "app.js"),
    "utf8",
  );
  const cashierOrderService = fs.readFileSync(
    path.join(workspace, "cashier-pos", "order-service.js"),
    "utf8",
  );
  const kitchenApiConfig = kitchenIndex.indexOf(
    "window.DMF_API_BASE_URL = window.DMF_API_BASE_URL || 'http://127.0.0.1:3001'",
  );
  const kitchenAppScript = kitchenIndex.indexOf('src="app.js"');

  assert.notEqual(kitchenApiConfig, -1);
  assert.ok(kitchenApiConfig < kitchenAppScript);
  assert.match(cashierIndex, /window\.DMF_API_BASE_URL\s*=\s*window\.DMF_API_BASE_URL\s*\|\|\s*'http:\/\/127\.0\.0\.1:3000'/);
  assert.match(cashierApp, /window\.DMF_API_BASE_URL \|\| 'http:\/\/127\.0\.0\.1:3000'/);
  assert.match(cashierOrderService, /window\.DMF_API_BASE_URL \|\| 'http:\/\/127\.0\.0\.1:3000'/);
});
