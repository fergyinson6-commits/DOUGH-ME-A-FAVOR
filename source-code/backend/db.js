const { Pool } = require("pg");
require("dotenv").config({
  path: process.env.DOTENV_CONFIG_PATH || ".env",
  override: process.env.DOTENV_CONFIG_OVERRIDE === "true",
});

const pool = new Pool({
  host: process.env.DB_HOST,
  port: process.env.DB_PORT,
  database: process.env.DB_NAME,
  user: process.env.DB_USER,
  password: process.env.DB_PASSWORD,
  options: "-c timezone=UTC",
});

module.exports = pool;