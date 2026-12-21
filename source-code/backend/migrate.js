const fs = require("fs/promises");
const path = require("path");

const MIGRATIONS_DIR = path.join(__dirname, "migrations");
const MIGRATION_LOCK_NAMESPACE = 1380207181;
const MIGRATION_LOCK_ID = 1;

function getExplicitEnvFile(args) {
  if (args.length === 0) return null;
  if (args.length !== 2 || args[0] !== "--env-file" || !args[1]) {
    throw new Error("Usage: node migrate.js [--env-file <path>]");
  }
  return args[1];
}

const explicitEnvFile = getExplicitEnvFile(process.argv.slice(2));
if (explicitEnvFile) {
  const dotenv = require("dotenv");
  const envFilePath = path.resolve(__dirname, explicitEnvFile);
  const result = dotenv.config({ path: envFilePath, override: true });
  if (result.error) {
    throw new Error("Unable to load the explicitly selected environment file.");
  }

  const requiredVariables = ["DB_HOST", "DB_PORT", "DB_NAME", "DB_USER", "DB_PASSWORD"];
  const missingVariables = requiredVariables.filter(
    (name) => typeof result.parsed?.[name] !== "string" || !result.parsed[name].trim(),
  );
  if (missingVariables.length > 0) {
    throw new Error(
      `The selected environment file is missing required variables: ${missingVariables.join(", ")}`,
    );
  }
}

const pool = require("./db");

function parseMigrationFilename(filename) {
  const match = filename.match(/^(\d+)_([A-Za-z0-9][A-Za-z0-9_-]*)\.sql$/);
  if (!match) {
    throw new Error(`Invalid migration filename: ${filename}`);
  }

  return {
    version: BigInt(match[1]).toString(),
    filename,
  };
}

async function getMigrations() {
  const entries = await fs.readdir(MIGRATIONS_DIR, { withFileTypes: true });
  const migrations = entries
    .filter((entry) => entry.isFile() && entry.name.endsWith(".sql"))
    .map((entry) => parseMigrationFilename(entry.name))
    .sort((left, right) => {
      const leftVersion = BigInt(left.version);
      const rightVersion = BigInt(right.version);
      return leftVersion < rightVersion ? -1 : leftVersion > rightVersion ? 1 : 0;
    });

  for (let index = 1; index < migrations.length; index += 1) {
    if (migrations[index - 1].version === migrations[index].version) {
      throw new Error(`Duplicate migration version: ${migrations[index].version}`);
    }
  }

  return migrations;
}

async function runMigrations() {
  const migrations = await getMigrations();
  const client = await pool.connect();
  let lockAcquired = false;
  let migrationError;
  let releaseError;

  try {
    await client.query(`
      CREATE TABLE IF NOT EXISTS public.schema_migrations (
        version TEXT PRIMARY KEY,
        filename TEXT NOT NULL,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
      )
    `);

    await client.query(
      "SELECT pg_advisory_lock($1, $2)",
      [MIGRATION_LOCK_NAMESPACE, MIGRATION_LOCK_ID],
    );
    lockAcquired = true;

    const appliedResult = await client.query(
      "SELECT version, filename FROM public.schema_migrations",
    );
    const appliedMigrations = new Map(
      appliedResult.rows.map((row) => [row.version, row.filename]),
    );

    for (const migration of migrations) {
      const appliedFilename = appliedMigrations.get(migration.version);
      if (appliedFilename !== undefined) {
        if (appliedFilename !== migration.filename) {
          throw new Error(
            `Migration ${migration.version} is recorded as ${appliedFilename}, `
            + `but the available file is ${migration.filename}.`,
          );
        }
        continue;
      }

      const sql = await fs.readFile(
        path.join(MIGRATIONS_DIR, migration.filename),
        "utf8",
      );

      await client.query("BEGIN");
      try {
        await client.query(sql);
        await client.query(
          `INSERT INTO public.schema_migrations (version, filename)
           VALUES ($1, $2)`,
          [migration.version, migration.filename],
        );
        await client.query("COMMIT");
        console.log(`Applied migration ${migration.version}: ${migration.filename}`);
      } catch (error) {
        try {
          await client.query("ROLLBACK");
        } catch (rollbackError) {
          releaseError = rollbackError;
          console.error(
            `Rollback failed for migration ${migration.filename}:`,
            rollbackError.message,
          );
        }
        throw error;
      }
    }

    console.log("Migration check complete.");
  } catch (error) {
    migrationError = error;
    throw error;
  } finally {
    let unlockError;
    if (lockAcquired) {
      try {
        await client.query(
          "SELECT pg_advisory_unlock($1, $2)",
          [MIGRATION_LOCK_NAMESPACE, MIGRATION_LOCK_ID],
        );
      } catch (error) {
        unlockError = error;
      }
    }

    const cleanupError = unlockError || releaseError;
    try {
      client.release(cleanupError);
    } catch (error) {
      if (migrationError || cleanupError) {
        console.error("Database client cleanup failed:", error.message);
      } else {
        throw error;
      }
    }

    if (unlockError) {
      if (migrationError) {
        console.error("Advisory lock release failed after migration error:", unlockError.message);
      } else {
        throw unlockError;
      }
    }
  }
}

async function main() {
  let migrationError;
  try {
    await runMigrations();
  } catch (error) {
    migrationError = error;
  }

  let poolError;
  try {
    await pool.end();
  } catch (error) {
    poolError = error;
  }

  if (migrationError) {
    console.error("Migration failed:", migrationError.message);
    if (poolError) {
      console.error("Database pool shutdown failed:", poolError.message);
    }
    process.exitCode = 1;
  } else if (poolError) {
    console.error("Database pool shutdown failed:", poolError.message);
    process.exitCode = 1;
  }
}

main().catch((error) => {
  console.error("Migration runner failed:", error.message);
  process.exitCode = 1;
});
