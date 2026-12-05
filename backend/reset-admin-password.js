const path = require("path");

const bcrypt = require("bcryptjs");

const BCRYPT_ROUNDS = 12;
const USERNAME_PATTERN = /^[a-z0-9._-]{3,64}$/;
const STAGING_TARGET = {
  DB_HOST: "127.0.0.1",
  DB_PORT: "5433",
  DB_NAME: "dmf_test",
  DB_USER: "dmf_test",
};

function validateTarget(env) {
  return Object.entries(STAGING_TARGET).every(([name, expected]) => env[name] === expected);
}

function validatePassword(password) {
  if (typeof password !== "string") return false;
  const length = Buffer.byteLength(password, "utf8");
  return length >= 12 && length <= 72;
}

function normalizeUsername(username) {
  const normalized = typeof username === "string" ? username.trim().toLowerCase() : "";
  return USERNAME_PATTERN.test(normalized) ? normalized : null;
}

async function promptHiddenPassword(input = process.stdin, output = process.stderr) {
  if (!input.isTTY || typeof input.setRawMode !== "function") {
    throw new Error("A terminal is required to enter the password securely.");
  }

  const wasPaused = input.isPaused();
  const previousEncoding = input.readableEncoding;
  let password = "";

  output.write("New ADMIN password (input hidden): ");
  input.setEncoding("utf8");
  input.setRawMode(true);
  input.resume();

  return new Promise((resolve, reject) => {
    const cleanup = () => {
      input.removeListener("data", onData);
      input.setRawMode(false);
      input.setEncoding(previousEncoding);
      if (wasPaused) input.pause();
      output.write("\n");
    };

    const onData = (chunk) => {
      for (const character of chunk) {
        if (character === "\u0003" || character === "\u0004") {
          cleanup();
          reject(new Error("Password entry cancelled."));
          return;
        }
        if (character === "\r" || character === "\n") {
          cleanup();
          resolve(password);
          return;
        }
        if (character === "\u007f" || character === "\b") {
          password = Array.from(password).slice(0, -1).join("");
        } else if (character >= " ") {
          password += character;
        }
      }
    };

    input.on("data", onData);
  });
}

async function resetAdminPassword({ pool, password, username }) {
  if (!validatePassword(password)) {
    throw new Error("The new password must be 12–72 UTF-8 bytes.");
  }

  const client = await pool.connect();
  let transactionStarted = false;
  try {
    await client.query("BEGIN");
    transactionStarted = true;
    await client.query("SELECT pg_advisory_xact_lock($1, $2)", [1380207181, 3]);

    const account = await client.query(
      `SELECT id
       FROM public.staff_users
       WHERE lower(username) = $1 AND role = 'ADMIN'
       FOR UPDATE`,
      [username],
    );
    if (account.rows.length !== 1) {
      throw new Error("The specified ADMIN account was not found.");
    }

    const passwordHash = await bcrypt.hash(password, BCRYPT_ROUNDS);
    const updated = await client.query(
      `UPDATE public.staff_users
       SET password_hash = $2, updated_at = CURRENT_TIMESTAMP
       WHERE id = $1 AND role = 'ADMIN'`,
      [account.rows[0].id, passwordHash],
    );
    if (updated.rowCount !== 1) {
      throw new Error("The specified ADMIN account could not be updated.");
    }

    await client.query(
      `UPDATE public.staff_sessions
       SET revoked_at = CURRENT_TIMESTAMP
       WHERE staff_user_id = $1 AND revoked_at IS NULL`,
      [account.rows[0].id],
    );
    await client.query("COMMIT");
    transactionStarted = false;
  } catch (error) {
    if (transactionStarted) {
      try {
        await client.query("ROLLBACK");
      } catch {
        throw new Error("Password reset failed and rollback could not be confirmed.");
      }
    }
    throw error;
  } finally {
    client.release();
  }
}

async function main() {
  const dotenv = require("dotenv");
  const envFile = path.join(__dirname, ".env.test");
  const result = dotenv.config({ path: envFile, override: true });
  if (result.error) {
    throw new Error("Unable to load backend/.env.test.");
  }
  const dbEnv = result.parsed;
  if (!validateTarget(dbEnv) || typeof dbEnv.DB_PASSWORD !== "string" || !dbEnv.DB_PASSWORD) {
    throw new Error("Refusing to reset a password outside the staging database target.");
  }

  const username = normalizeUsername(process.env.DMF_ADMIN_RESET_USERNAME);
  if (!username) {
    throw new Error("Set DMF_ADMIN_RESET_USERNAME to the target ADMIN username.");
  }

  const password = await promptHiddenPassword();
  if (!validatePassword(password)) {
    throw new Error("The new password must be 12–72 UTF-8 bytes.");
  }

  const { Pool } = require("pg");
  const pool = new Pool({
    host: STAGING_TARGET.DB_HOST,
    port: Number(STAGING_TARGET.DB_PORT),
    database: STAGING_TARGET.DB_NAME,
    user: STAGING_TARGET.DB_USER,
    password: dbEnv.DB_PASSWORD,
    options: "-c timezone=UTC",
  });

  try {
    await resetAdminPassword({ pool, password, username });
    console.log("ADMIN password reset completed; active sessions were revoked.");
  } finally {
    await pool.end();
  }
}

if (require.main === module) {
  main().catch((error) => {
    console.error("ADMIN password reset failed:", error.message);
    process.exitCode = 1;
  });
}

module.exports = {
  normalizeUsername,
  resetAdminPassword,
  validatePassword,
  validateTarget,
};
