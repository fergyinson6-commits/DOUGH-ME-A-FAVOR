"use strict";

const assert = require("node:assert/strict");
const path = require("node:path");
const { test } = require("node:test");
const {
  configureStagingEnvironment,
  startStagingServer,
  STAGING_ENV_PATH,
} = require("../start-staging");

const stagingConfig = {
  DB_HOST: "127.0.0.1",
  DB_PORT: "5433",
  DB_NAME: "dmf_test",
  DB_USER: "dmf_test",
  DB_PASSWORD: "test-only-placeholder",
};

test("staging launcher overrides ambient database settings with the fixed staging target", () => {
  const env = {
    DB_HOST: "127.0.0.1",
    DB_PORT: "5432",
    DB_NAME: "dmf_kiosk",
    DB_USER: "main_user",
  };

  configureStagingEnvironment({
    env,
    loadConfig: () => ({ ...stagingConfig, APP_MODE: "staging" }),
  });

  assert.equal(env.DB_HOST, "127.0.0.1");
  assert.equal(env.DB_PORT, "5433");
  assert.equal(env.DB_NAME, "dmf_test");
  assert.equal(env.DB_USER, "dmf_test");
  assert.equal(env.APP_MODE, "staging");
  assert.equal(env.DOTENV_CONFIG_PATH, path.join(__dirname, "..", ".env.test"));
  assert.equal(env.DOTENV_CONFIG_OVERRIDE, "true");
});

test("staging launcher refuses mismatched targets before changing the environment", () => {
  const env = { DB_PORT: "5432" };

  assert.throws(
    () => configureStagingEnvironment({
      env,
      loadConfig: () => ({ ...stagingConfig, DB_PORT: "5432" }),
    }),
    /Staging database target is missing or mismatched/,
  );
  assert.deepEqual(env, { DB_PORT: "5432" });
});

test("staging launcher refuses missing database credentials", () => {
  assert.throws(
    () => configureStagingEnvironment({
      env: {},
      loadConfig: () => {
        const { DB_PASSWORD, ...withoutPassword } = stagingConfig;
        return withoutPassword;
      },
    }),
    /Staging database target is missing or mismatched/,
  );
});

test("staging environment path is scoped to the backend directory", () => {
  assert.equal(STAGING_ENV_PATH, path.join(__dirname, "..", ".env.test"));
});

test("staging launcher starts the app with configured host and port", () => {
  const env = {
    PORT: "3100",
    HOST: "0.0.0.0",
    NODE_ENV: "development",
  };
  let listenArguments;
  let appEnvironment;
  const server = {};
  const app = {
    listen: (...args) => {
      listenArguments = args;
      return server;
    },
  };

  const started = startStagingServer({
    env,
    loadConfig: () => ({ ...stagingConfig }),
    loadServer: () => ({
      createApp: ({ env: runtimeEnv }) => {
        appEnvironment = runtimeEnv;
        return app;
      },
    }),
  });

  assert.equal(started, server);
  assert.equal(appEnvironment.KDS_LOCAL_WRITES_ENABLED, undefined);
  assert.equal(listenArguments[0], 3100);
  assert.equal(listenArguments[1], "0.0.0.0");
  assert.equal(typeof listenArguments[2], "function");
});
