require("dotenv").config();

const bcrypt = require("bcryptjs");
const pool = require("./db");

const USERNAME_PATTERN = /^[a-z0-9._-]{3,64}$/;

async function main() {
  const username = process.env.DMF_BOOTSTRAP_ADMIN_USERNAME?.trim().toLowerCase();
  const password = process.env.DMF_BOOTSTRAP_ADMIN_PASSWORD;
  const displayName = process.env.DMF_BOOTSTRAP_ADMIN_DISPLAY_NAME?.trim();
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

  const client = await pool.connect();
  let transactionStarted = false;
  try {
    await client.query("BEGIN");
    transactionStarted = true;
    await client.query("SELECT pg_advisory_xact_lock($1, $2)", [1380207181, 2]);
    const admins = await client.query(
      "SELECT id FROM public.staff_users WHERE role = 'ADMIN' LIMIT 1",
    );
    if (admins.rows.length > 0) {
      throw new Error("An admin account already exists; bootstrap is one-time only.");
    }

    const passwordHash = await bcrypt.hash(password, 12);
    await client.query(
      `INSERT INTO public.staff_users (username, display_name, password_hash, role)
       VALUES ($1, $2, $3, 'ADMIN')`,
      [username, displayName, passwordHash],
    );
    await client.query("COMMIT");
    transactionStarted = false;
    console.log("Initial admin account created.");
  } catch (error) {
    if (transactionStarted) {
      try {
        await client.query("ROLLBACK");
      } catch (rollbackError) {
        console.error("Admin bootstrap rollback failed:", rollbackError.message);
      }
    }
    throw error;
  } finally {
    client.release();
    await pool.end();
  }
}

main().catch((error) => {
  console.error("Admin bootstrap failed:", error.message);
  process.exitCode = 1;
});
