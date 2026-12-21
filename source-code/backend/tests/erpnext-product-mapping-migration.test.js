const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const { randomBytes } = require("node:crypto");
const { readFile } = require("node:fs/promises");
const path = require("node:path");
const { test } = require("node:test");
const { Pool } = require("pg");

const backendDirectory = path.resolve(__dirname, "..");
const migrationPath = path.join(
  backendDirectory,
  "migrations",
  "011_erpnext_product_mapping.sql",
);

const expectedMappings = [
  [1, "Cheese Pizza (Slice)", "CHEESE-PIZZA-SLICE"],
  [2, "Cheese Pizza (Whole)", "CHEESE-PIZZA-WHOLE"],
  [3, "Pepperoni Pizza (Slice)", "PEPPERONI-PIZZA-SLICE"],
  [4, "Pepperoni Pizza (Whole)", "PEPPERONI-PIZZA-WHOLE"],
  [5, "Hawaiian Pizza (Slice)", "HAWAIIAN-PIZZA-SLICE"],
  [6, "Hawaiian Pizza (Whole)", "HAWAIIAN-PIZZA-WHOLE"],
  [7, "All-Meat Pizza (Slice)", "ALL-MEAT-PIZZA-SLICE"],
  [8, "All-Meat Pizza (Whole)", "ALL-MEAT-PIZZA-WHOLE"],
  [9, "Regular Fries", "REGULAR-FRIES"],
  [10, "Cheese Fries", "CHEESE-FRIES"],
  [11, "Bacon Cheese Fries", "BACON-CHEESE-FRIES"],
  [12, "Classic Cheeseburger", "CLASSIC-CHEESEBURGER"],
  [13, "Double Cheeseburger", "DOUBLE-CHEESEBURGER"],
  [14, "Crispy Chicken Burger", "CRISPY-CHICKEN-BURGER"],
  [15, "Soft Drink", "SOFT-DRINK"],
  [16, "Iced Tea", "ICED-TEA"],
  [17, "Lemonade", "LEMONADE"],
  [18, "Water", "WATER"],
  [19, "Burger Combo", "BURGER-COMBO"],
  [20, "Barkada Combo - Choose 2 Whole Pizzas", "BARKADA-COMBO"],
];

const runId = randomBytes(8).toString("hex");
const containerName = `dmf-pmapping-${process.pid}-${runId}`;
const containerLabel = "com.dough-me-a-favor.product-mapping-test";
const postgresPassword = randomBytes(24).toString("hex");
const pools = new Set();

let hostPort;
let adminPool;
let containerStarted = false;

function docker(args, { allowFailure = false } = {}) {
  const result = spawnSync("docker", args, {
    encoding: "utf8",
    windowsHide: true,
  });

  if (result.error) {
    throw new Error(`Unable to run Docker CLI: ${result.error.message}`);
  }

  if (result.status !== 0 && !allowFailure) {
    throw new Error(
      `Docker command failed: ${result.stderr.trim()}`,
    );
  }

  return {
    status: result.status,
    stdout: result.stdout.trim(),
    stderr: result.stderr.trim(),
  };
}

function quoteIdentifier(identifier) {
  return `"${identifier.replace(/"/g, '""')}"`;
}

async function waitForPostgres(pool) {
  let lastError;

  for (let attempt = 0; attempt < 60; attempt += 1) {
    try {
      const result = await pool.query(`
        SELECT
          current_database() AS database,
          current_setting('server_version_num') AS version
      `);

      if (
        result.rows[0].database === "postgres" &&
        result.rows[0].version.startsWith("18")
      ) {
        return;
      }
    } catch (error) {
      lastError = error;
    }

    await new Promise((resolve) => setTimeout(resolve, 500));
  }

  throw new Error(
    `Disposable PostgreSQL did not become ready: ${lastError?.message || "unknown error"}`,
  );
}

async function createDatabase(suffix) {
  const database = `dmf_pm_${runId}_${suffix}`;

  assert.ok(database.length <= 63);
  assert.notEqual(database, "dmf_kiosk");
  assert.notEqual(database, "dmf_test");

  const identity = await adminPool.query("SELECT current_database()");
  assert.equal(identity.rows[0].current_database, "postgres");

  await adminPool.query(
    `CREATE DATABASE ${quoteIdentifier(database)}`,
  );

  const pool = new Pool({
    host: "127.0.0.1",
    port: hostPort,
    database,
    user: "postgres",
    password: postgresPassword,
    connectionTimeoutMillis: 3000,
    max: 5,
  });

  pools.add(pool);

  const verification = await pool.query(`
    SELECT current_database(), current_setting('server_version_num')
  `);

  assert.equal(verification.rows[0].current_database, database);
  assert.ok(verification.rows[0].current_setting.startsWith("18"));

  return { database, pool };
}

function categoryFor(id) {
  if (id <= 8) return "Pizza";
  if (id <= 11) return "Fries";
  if (id <= 14) return "Burgers";
  if (id <= 18) return "Drinks";
  return "Combos";
}

async function createFixture(pool, { missingProductId = null } = {}) {
  await pool.query(`
    CREATE TABLE public.products (
      id INTEGER PRIMARY KEY,
      name VARCHAR(255) NOT NULL,
      category VARCHAR(100) NOT NULL,
      price NUMERIC(10, 2) NOT NULL CHECK (price >= 0),
      image_url TEXT,
      is_available BOOLEAN NOT NULL DEFAULT TRUE,
      created_at TIMESTAMP WITHOUT TIME ZONE DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE public.orders (
      id INTEGER PRIMARY KEY,
      order_number VARCHAR(30) NOT NULL UNIQUE
    );

    CREATE TABLE public.order_items (
      id INTEGER PRIMARY KEY,
      order_id INTEGER NOT NULL REFERENCES public.orders(id),
      product_id INTEGER NOT NULL,
      quantity INTEGER NOT NULL,
      unit_price NUMERIC(10, 2) NOT NULL,
      subtotal NUMERIC(10, 2) NOT NULL,
      CONSTRAINT order_items_product_id_fkey
        FOREIGN KEY (product_id) REFERENCES public.products(id)
    );
  `);

  for (const [id, name] of expectedMappings) {
    if (id === missingProductId) continue;

    await pool.query(
      `INSERT INTO public.products
        (id, name, category, price, image_url, is_available)
       VALUES ($1, $2, $3, $4, NULL, TRUE)`,
      [id, name, categoryFor(id), (id * 10).toFixed(2)],
    );
  }

  await pool.query(`
    INSERT INTO public.orders (id, order_number)
    VALUES (100, 'HISTORY-100'), (101, 'HISTORY-101');

    INSERT INTO public.order_items
      (id, order_id, product_id, quantity, unit_price, subtotal)
    VALUES
      (1001, 100, 1, 2, 59.00, 118.00),
      (1002, 100, 19, 1, 179.00, 179.00),
      (1003, 101, 20, 1, 899.00, 899.00);
  `);
}

async function snapshotProducts(pool) {
  const result = await pool.query(`
    SELECT
      id,
      name,
      category,
      price::text AS price,
      image_url,
      is_available,
      created_at::text AS created_at
    FROM public.products
    ORDER BY id
  `);

  return result.rows;
}

async function snapshotOrderItems(pool) {
  const result = await pool.query(`
    SELECT
      id,
      order_id,
      product_id,
      quantity,
      unit_price::text AS unit_price,
      subtotal::text AS subtotal
    FROM public.order_items
    ORDER BY id
  `);

  return result.rows;
}

async function applyMigration(pool, sql) {
  const client = await pool.connect();

  try {
    await client.query("BEGIN");
    await client.query(sql);
    await client.query("COMMIT");
  } catch (error) {
    try {
      await client.query("ROLLBACK");
    } catch (rollbackError) {
      console.error("Migration test rollback failed:", rollbackError.message);
    }

    throw error;
  } finally {
    client.release();
  }
}

test(
  "Migration 011 safely maps existing DMF products to ERPNext Items",
  { timeout: 180000 },
  async (t) => {
    const migrationSql = await readFile(migrationPath, "utf8");

    assert.ok(migrationSql.trim().length > 0);
    assert.match(migrationSql, /erpnext_item_code/i);

    t.after(async () => {
      for (const pool of pools) {
        await pool.end();
      }

      if (containerStarted) {
        const inspection = docker(
          [
            "inspect",
            "--format",
            `{{index .Config.Labels "${containerLabel}"}}`,
            containerName,
          ],
          { allowFailure: true },
        );

        if (inspection.status === 0) {
          assert.equal(inspection.stdout, runId);

          docker([
            "rm",
            "--force",
            "--volumes",
            containerName,
          ]);
        }
      }
    });

    docker([
      "run",
      "--detach",
      "--pull=never",
      "--name",
      containerName,
      "--label",
      `${containerLabel}=${runId}`,
      "--publish",
      "127.0.0.1::5432",
      "--env",
      "POSTGRES_USER=postgres",
      "--env",
      `POSTGRES_PASSWORD=${postgresPassword}`,
      "--env",
      "POSTGRES_DB=postgres",
      "postgres:18",
    ]);

    containerStarted = true;

    const portResult = docker([
      "port",
      containerName,
      "5432/tcp",
    ]);

    const portMatch = portResult.stdout.match(/127\.0\.0\.1:(\d+)/);

    assert.ok(portMatch, `Unable to identify disposable port: ${portResult.stdout}`);

    hostPort = Number(portMatch[1]);

    adminPool = new Pool({
      host: "127.0.0.1",
      port: hostPort,
      database: "postgres",
      user: "postgres",
      password: postgresPassword,
      connectionTimeoutMillis: 1000,
      max: 10,
    });

    pools.add(adminPool);

    await waitForPostgres(adminPool);

    await t.test(
      "maps all 20 existing products and preserves historical data",
      async () => {
        const { pool } = await createDatabase("success");

        await createFixture(pool);

        const productsBefore = await snapshotProducts(pool);
        const orderItemsBefore = await snapshotOrderItems(pool);

        await applyMigration(pool, migrationSql);

        const column = await pool.query(`
          SELECT data_type, is_nullable
          FROM information_schema.columns
          WHERE table_schema = 'public'
            AND table_name = 'products'
            AND column_name = 'erpnext_item_code'
        `);

        assert.equal(column.rows.length, 1);
        assert.equal(column.rows[0].data_type, "text");
        assert.equal(column.rows[0].is_nullable, "YES");

        const mapped = await pool.query(`
          SELECT id, name, erpnext_item_code
          FROM public.products
          ORDER BY id
        `);

        assert.deepEqual(
          mapped.rows.map((row) => [
            row.id,
            row.name,
            row.erpnext_item_code,
          ]),
          expectedMappings,
        );

        assert.deepEqual(
          await snapshotProducts(pool),
          productsBefore,
        );

        assert.deepEqual(
          await snapshotOrderItems(pool),
          orderItemsBefore,
        );

        const constraint = await pool.query(`
          SELECT contype
          FROM pg_constraint
          WHERE conrelid = 'public.products'::regclass
            AND conname = 'products_erpnext_item_code_unique'
        `);

        assert.equal(constraint.rows.length, 1);
        assert.equal(constraint.rows[0].contype, "u");

        await pool.query(`
          INSERT INTO public.products
            (id, name, category, price)
          VALUES
            (21, 'Future Product A', 'Other', 10),
            (22, 'Future Product B', 'Other', 20)
        `);

        const nullMappings = await pool.query(`
          SELECT COUNT(*)::integer AS count
          FROM public.products
          WHERE id IN (21, 22)
            AND erpnext_item_code IS NULL
        `);

        assert.equal(nullMappings.rows[0].count, 2);

        await assert.rejects(
          pool.query(
            `UPDATE public.products
             SET erpnext_item_code = $1
             WHERE id = 21`,
            [expectedMappings[0][2]],
          ),
          (error) => error.code === "23505",
        );
      },
    );

    await t.test(
      "rolls back completely when an expected product is missing",
      async () => {
        const { pool } = await createDatabase("rollback");

        await createFixture(pool, { missingProductId: 5 });

        const productsBefore = await snapshotProducts(pool);
        const orderItemsBefore = await snapshotOrderItems(pool);

        await assert.rejects(
          applyMigration(pool, migrationSql),
          /expected.*20|mapped.*19|product.*missing/i,
        );

        const column = await pool.query(`
          SELECT COUNT(*)::integer AS count
          FROM information_schema.columns
          WHERE table_schema = 'public'
            AND table_name = 'products'
            AND column_name = 'erpnext_item_code'
        `);

        assert.equal(column.rows[0].count, 0);

        assert.deepEqual(
          await snapshotProducts(pool),
          productsBefore,
        );

        assert.deepEqual(
          await snapshotOrderItems(pool),
          orderItemsBefore,
        );
      },
    );
  },
);