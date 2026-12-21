"use strict";

const fs = require("node:fs");
const path = require("node:path");
const dotenv = require("dotenv");

const STAGING_ENV_PATH = path.join(__dirname, ".env.test");
const EXPECTED_STAGING_TARGET = Object.freeze({
  DB_HOST: "127.0.0.1",
  DB_PORT: "5433",
  DB_NAME: "dmf_test",
  DB_USER: "dmf_test",
});

function readStagingConfig() {
  return dotenv.parse(fs.readFileSync(STAGING_ENV_PATH));
}

function configureStagingEnvironment({ env = process.env, loadConfig = readStagingConfig } = {}) {
  const stagingConfig = loadConfig();
  const targetMatches = Object.entries(EXPECTED_STAGING_TARGET).every(
    ([key, expected]) => stagingConfig[key] === expected,
  );
  if (!targetMatches || !stagingConfig.DB_PASSWORD) {
    throw new Error("Staging database target is missing or mismatched; server was not started.");
  }

  Object.assign(env, stagingConfig);
  env.DOTENV_CONFIG_PATH = STAGING_ENV_PATH;
  env.DOTENV_CONFIG_OVERRIDE = "true";
  return env;
}

function startStagingServer({
  env = process.env,
  loadConfig = readStagingConfig,
  loadServer = () => require("./server"),
} = {}) {
  configureStagingEnvironment({ env, loadConfig });
  const { createApp } = loadServer();
  const port = Number(env.PORT || 3000);
  const host = env.HOST || "127.0.0.1";
  return createApp({ env }).listen(port, host, () => {
    console.log(`Server listening on ${host}:${port}`);
  });
}

if (require.main === module) {
  try {
    startStagingServer();
  } catch (error) {
    console.error("Staging backend startup failed:", error.message);
    process.exitCode = 1;
  }
}

module.exports = { configureStagingEnvironment, startStagingServer, STAGING_ENV_PATH };
