"use strict";

const { configureStagingEnvironment } = require("./start-staging");

const KDS_LOOPBACK_HOST = "127.0.0.1";
const KDS_STAGING_PORT = 3001;
const KDS_LOCAL_ORIGINS = [
  "http://127.0.0.1:4179",
  "http://127.0.0.1:5500",
];

function includeLocalKdsOrigins(existingOrigins) {
  const origins = new Set(
    (existingOrigins || "")
      .split(",")
      .map((origin) => origin.trim())
      .filter(Boolean),
  );
  KDS_LOCAL_ORIGINS.forEach((origin) => origins.add(origin));
  return [...origins].join(",");
}

function applyLocalKdsSettings(env) {
  Object.assign(env, {
    NODE_ENV: "development",
    HOST: KDS_LOOPBACK_HOST,
    CORS_ORIGINS: includeLocalKdsOrigins(env.CORS_ORIGINS),
    KDS_LOCAL_WRITES_ENABLED: "true",
    KDS_WRITE_ORIGINS: KDS_LOCAL_ORIGINS.join(","),
  });
  return env;
}

function reportStartupError(error) {
  const code = error && typeof error.code === "string" ? error.code : "UNKNOWN";
  const message = error && typeof error.message === "string"
    ? error.message
    : String(error);
  console.error(`Local KDS staging backend startup failed [${code}]: ${message}`);
  process.exitCode = 1;
}

function startKdsStagingServer({
  env = process.env,
  loadConfig,
  loadServer = () => require("./server"),
  pool,
  listenPort = KDS_STAGING_PORT,
} = {}) {
  const stagingEnv = configureStagingEnvironment({ env, loadConfig });
  const { createApp } = loadServer();
  const runtimeEnv = {
    ...applyLocalKdsSettings(stagingEnv),
    PORT: String(KDS_STAGING_PORT),
  };

  const server = createApp({ pool, env: runtimeEnv }).listen(listenPort, KDS_LOOPBACK_HOST);
  const onStartupError = (error) => reportStartupError(error);
  server.once("error", onStartupError);
  server.once("listening", () => {
    server.removeListener("error", onStartupError);
    const address = server.address();
    if (
      !address ||
      typeof address !== "object" ||
      typeof address.address !== "string" ||
      typeof address.port !== "number"
    ) {
      console.error(
        "Local KDS staging backend startup failed: listening server did not provide a TCP address.",
      );
      process.exitCode = 1;
      return;
    }

    console.log(`Local KDS staging backend listening on ${address.address}:${address.port}`);
  });
  return server;
}

if (require.main === module) {
  try {
    startKdsStagingServer();
  } catch (error) {
    reportStartupError(error);
  }
}

module.exports = {
  KDS_LOOPBACK_HOST,
  KDS_STAGING_PORT,
  applyLocalKdsSettings,
  startKdsStagingServer,
};
