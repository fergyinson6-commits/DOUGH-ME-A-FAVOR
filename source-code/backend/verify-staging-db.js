"use strict";

const fs = require("fs");
const path = require("path");
const dotenv = require("dotenv");

const EXPECTED_TARGET = Object.freeze({
  DB_HOST: "127.0.0.1",
  DB_PORT: "5433",
  DB_NAME: "dmf_test",
  DB_USER: "dmf_test",
});

const IDENTITY_QUERY =
  "SELECT current_database(), current_user, inet_server_addr(), inet_server_port();";

function safeErrorCode(error) {
  const code = typeof error?.code === "string" ? error.code.toUpperCase() : "";
  return /^[A-Z0-9_]{1,32}$/.test(code) ? code : "UNAVAILABLE";
}

function safeErrorMessage(error, stagingEnv) {
  let message = typeof error?.message === "string"
    ? error.message
    : "Unspecified error.";
  const valuesToRedact = [
    stagingEnv.DB_PASSWORD,
    ...Object.values(EXPECTED_TARGET),
  ].filter((value) => typeof value === "string" && value.length > 0);

  valuesToRedact.sort((left, right) => right.length - left.length);
  for (const value of valuesToRedact) {
    message = message.split(value).join("[redacted]");
  }
  message = message
    .replace(/postgres(?:ql)?:\/\/[^\s"'<>]+/gi, "[connection string redacted]")
    .replace(/(password|passwd|token|cookie)\s*[:=]\s*[^\s,;]+/gi, "$1=[redacted]")
    .replace(/[\r\n\t]+/g, " ")
    .replace(/[^\x20-\x7E]/g, "?");
  return message.slice(0, 240);
}

function reportFailure(stage, code, message) {
  console.error(`FAIL: stage=${stage} code=${code} message=${message}`);
  process.exitCode = 1;
}

async function main() {
  const envFilePath = path.resolve(__dirname, ".env.test");
  let stagingEnv;
  try {
    stagingEnv = dotenv.parse(fs.readFileSync(envFilePath));
  } catch {
    reportFailure(
      "staging configuration",
      "CONFIG_FILE_UNAVAILABLE",
      "Required backend/.env.test could not be loaded; no connection was attempted.",
    );
    return;
  }

  const targetMatches = Object.entries(EXPECTED_TARGET).every(
    ([name, expected]) => stagingEnv[name] === expected,
  );
  if (!targetMatches) {
    reportFailure(
      "staging configuration",
      "TARGET_MISMATCH",
      "Required staging target is missing or mismatched in backend/.env.test; no connection was attempted.",
    );
    return;
  }

  if (typeof stagingEnv.DB_PASSWORD !== "string" || stagingEnv.DB_PASSWORD.length === 0) {
    reportFailure(
      "staging configuration",
      "PASSWORD_MISSING",
      "DB_PASSWORD is missing from backend/.env.test; no connection was attempted.",
    );
    return;
  }

  const { Client } = require("pg");
  const client = new Client({
    host: EXPECTED_TARGET.DB_HOST,
    port: Number(EXPECTED_TARGET.DB_PORT),
    database: EXPECTED_TARGET.DB_NAME,
    user: EXPECTED_TARGET.DB_USER,
    password: stagingEnv.DB_PASSWORD,
    connectionTimeoutMillis: 5000,
  });

  let identity = null;
  let connectionEndpoint = null;
  let failure = null;
  let stage = "PostgreSQL connection";

  try {
    await client.connect();
    stage = "socket endpoint verification";
    connectionEndpoint = {
      address: client.connection.stream.remoteAddress,
      port: client.connection.stream.remotePort,
    };
    if (
      connectionEndpoint.address !== EXPECTED_TARGET.DB_HOST
      || Number(connectionEndpoint.port) !== Number(EXPECTED_TARGET.DB_PORT)
    ) {
      failure = {
        stage,
        code: "SOCKET_ENDPOINT_MISMATCH",
        message: "Connected socket endpoint did not match the staging target.",
      };
    }

    if (!failure) {
      stage = "SQL identity query";
      const result = await client.query(IDENTITY_QUERY);
      if (result.rows.length !== 1) {
        failure = {
          stage,
          code: "UNEXPECTED_RESULT",
          message: "Identity query returned an unexpected result.",
        };
      } else {
        identity = result.rows[0];
      }
    }

    if (identity) {
      stage = "SQL identity comparison";
      if (
        identity.current_database !== EXPECTED_TARGET.DB_NAME
        || identity.current_user !== EXPECTED_TARGET.DB_USER
      ) {
        failure = {
          stage,
          code: "IDENTITY_MISMATCH",
          message: "SQL identity did not match the staging database and user.",
        };
      }
    }
  } catch (error) {
    failure = {
      stage,
      code: safeErrorCode(error),
      message: safeErrorMessage(error, stagingEnv),
    };
  } finally {
    try {
      await client.end();
    } catch (error) {
      if (!failure) {
        failure = {
          stage: "connection cleanup",
          code: safeErrorCode(error),
          message: safeErrorMessage(error, stagingEnv),
        };
      }
    }
  }

  if (failure) {
    reportFailure(failure.stage, failure.code, failure.message);
    return;
  }

  if (!identity || !connectionEndpoint) {
    reportFailure(
      "SQL identity comparison",
      "IDENTITY_UNAVAILABLE",
      "Database identity could not be verified.",
    );
    return;
  }

  console.log("PASS: staging database identity verified.");
}

main().catch(() => {
  console.error("FAIL: staging identity diagnostic failed; details are withheld.");
  process.exitCode = 1;
});
