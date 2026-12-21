const net = require("node:net");

const EXPECTED_DATABASE = "dmf_kiosk";
const EXPECTED_DATABASE_HOST = "dmf-postgres";
const EXPECTED_DATABASE_PORT = "5432";
const BCRYPT_ROUNDS = 12;
const USERNAME_PATTERN = /^[a-z0-9._-]{3,64}$/;

function validateDatabaseConfiguration(pool, env) {
  if (env.DB_NAME !== EXPECTED_DATABASE) {
    throw new Error("Admin bootstrap refused: DB_NAME must be dmf_kiosk.");
  }
  if (env.DB_HOST !== EXPECTED_DATABASE_HOST) {
    throw new Error("Admin bootstrap refused: DB_HOST must be dmf-postgres.");
  }
  if (env.DB_PORT !== EXPECTED_DATABASE_PORT) {
    throw new Error("Admin bootstrap refused: DB_PORT must be 5432.");
  }

  const poolOptions = pool?.options;
  if (
    poolOptions?.database !== EXPECTED_DATABASE
    || poolOptions.host !== EXPECTED_DATABASE_HOST
    || String(poolOptions.port) !== EXPECTED_DATABASE_PORT
  ) {
    throw new Error(
      "Admin bootstrap refused: the connection pool must target dmf-postgres:5432/dmf_kiosk.",
    );
  }
}

async function verifyConnectedDatabase(client) {
  let result;
  try {
    result = await client.query(
      `SELECT current_database() AS database_name,
              inet_server_port()::text AS server_port,
              host(inet_server_addr()) AS server_address`,
    );
  } catch {
    throw new Error(
      "Unable to verify the connected PostgreSQL identity; admin bootstrap aborted.",
    );
  }

  const identity = result?.rows?.[0];
  if (
    identity?.database_name !== EXPECTED_DATABASE
    || identity.server_port !== EXPECTED_DATABASE_PORT
    || typeof identity.server_address !== "string"
    || net.isIP(identity.server_address) === 0
  ) {
    throw new Error(
      "Connected PostgreSQL identity does not match the approved dmf_kiosk service; admin bootstrap aborted.",
    );
  }
}

function validateBootstrapInput(env) {
  const username = env.DMF_BOOTSTRAP_ADMIN_USERNAME?.trim().toLowerCase();
  const password = env.DMF_BOOTSTRAP_ADMIN_PASSWORD;
  const displayName = env.DMF_BOOTSTRAP_ADMIN_DISPLAY_NAME?.trim();
  if (
    !username
    || !USERNAME_PATTERN.test(username)
    || typeof password !== "string"
    || Buffer.byteLength(password, "utf8") < 12
    || Buffer.byteLength(password, "utf8") > 72
    || !displayName
    || displayName.length > 100
  ) {
    throw new Error(
      "Provide a valid bootstrap username, a 12–72 byte password, and display name through DMF_BOOTSTRAP_ADMIN_* environment variables.",
    );
  }

  return { username, password, displayName };
}

async function bootstrapAdmin({ pool, bcrypt, env = process.env }) {
  validateDatabaseConfiguration(pool, env);
  const { username, password, displayName } = validateBootstrapInput(env);

  let client;
  try {
    client = await pool.connect();
  } catch {
    throw new Error(
      "Unable to connect to the approved PostgreSQL service; admin bootstrap aborted.",
    );
  }

  let transactionStarted = false;
  try {
    await verifyConnectedDatabase(client);

    await client.query("BEGIN");
    transactionStarted = true;
    await client.query("SELECT pg_advisory_xact_lock($1, $2)", [1380207181, 2]);
    const admins = await client.query(
      "SELECT id FROM public.staff_users WHERE role = 'ADMIN' LIMIT 1",
    );
    if (admins.rows.length > 0) {
      throw new Error("An admin account already exists; bootstrap is one-time only.");
    }

    const passwordHash = await bcrypt.hash(password, BCRYPT_ROUNDS);
    await client.query(
      `INSERT INTO public.staff_users (username, display_name, password_hash, role)
       VALUES ($1, $2, $3, 'ADMIN')`,
      [username, displayName, passwordHash],
    );
    await client.query("COMMIT");
    transactionStarted = false;
  } catch (error) {
    if (transactionStarted) {
      try {
        await client.query("ROLLBACK");
      } catch {
        throw new Error("Admin bootstrap failed and rollback could not be confirmed.");
      }
    }
    throw error;
  } finally {
    client.release();
  }
}

async function main({
  loadEnvironment = () => require("dotenv").config(),
  createPool = () => require("./db"),
  bcrypt,
  env,
  log = console.log,
} = {}) {
  loadEnvironment();
  const passwordHasher = bcrypt || require("bcryptjs");
  const pool = createPool();

  try {
    await bootstrapAdmin({ pool, bcrypt: passwordHasher, env: env || process.env });
    log("Initial admin account created.");
  } finally {
    await pool.end();
  }
}

if (require.main === module) {
  main().catch((error) => {
    console.error("Admin bootstrap failed:", error.message);
    process.exitCode = 1;
  });
}

module.exports = { bootstrapAdmin, main };
