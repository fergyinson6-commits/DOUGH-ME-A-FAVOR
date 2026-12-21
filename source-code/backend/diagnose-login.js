const bcrypt = require("bcryptjs");
const { Pool } = require("pg");
require("dotenv").config({ path: ".env.test", override: true });

const pool = new Pool({
  host: process.env.DB_HOST,
  port: Number(process.env.DB_PORT),
  database: process.env.DB_NAME,
  user: process.env.DB_USER,
  password: process.env.DB_PASSWORD,
});

(async () => {
  const result = await pool.query(
    "SELECT password_hash FROM public.staff_users WHERE username = $1",
    ["dmf_admin"]
  );

  const hash = result.rows[0]?.password_hash;

  console.log("User found:", !!hash);
  console.log("Hash length:", hash?.length);
  console.log("Hash prefix:", hash?.slice(0, 7));

  if (hash) {
    console.log("Bcrypt compare:", await bcrypt.compare("TemporaryDMF2026!", hash));
  }

  await pool.end();
})().catch(async error => {
  console.error("Diagnostic error:", error.message);
  await pool.end();
});
