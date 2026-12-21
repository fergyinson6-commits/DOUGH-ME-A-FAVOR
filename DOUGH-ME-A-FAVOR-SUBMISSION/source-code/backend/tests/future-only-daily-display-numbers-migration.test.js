const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const { randomBytes } = require("node:crypto");
const { readFile, readdir } = require("node:fs/promises");
const path = require("node:path");
const { test } = require("node:test");
const { Pool } = require("pg");

const backendDirectory = path.resolve(__dirname, "..");
const migrationsDirectory = path.join(backendDirectory, "migrations");
const runId = randomBytes(8).toString("hex");
const containerName = `dmf-phase1k-${process.pid}-${runId}`;
const containerLabel = "com.dough-me-a-favor.phase1k-test";
const postgresPassword = randomBytes(24).toString("hex");
const pools = new Set();
const legacyHistoricalBackfillMigration005 = `
ALTER TABLE public.orders
  ADD COLUMN display_order_date DATE,
  ADD COLUMN display_order_number INTEGER;

CREATE TABLE public.daily_order_counters (
  order_date DATE PRIMARY KEY,
  last_number INTEGER NOT NULL CHECK (last_number >= 0)
);

WITH ranked_orders AS (
  SELECT
    id,
    (created_at AT TIME ZONE 'UTC'
      AT TIME ZONE 'Asia/Manila')::date AS order_date,
    ROW_NUMBER() OVER (
      PARTITION BY (
        created_at AT TIME ZONE 'UTC'
        AT TIME ZONE 'Asia/Manila'
      )::date
      ORDER BY created_at ASC, id ASC
    )::integer AS display_number
  FROM public.orders
)
UPDATE public.orders AS o
SET
  display_order_date = r.order_date,
  display_order_number = r.display_number
FROM ranked_orders AS r
WHERE o.id = r.id;

INSERT INTO public.daily_order_counters (order_date, last_number)
SELECT display_order_date, MAX(display_order_number)
FROM public.orders
GROUP BY display_order_date;

ALTER TABLE public.orders
  ALTER COLUMN display_order_date SET NOT NULL,
  ALTER COLUMN display_order_number SET NOT NULL;

ALTER TABLE public.orders
  ADD CONSTRAINT orders_display_number_positive
    CHECK (display_order_number > 0),
  ADD CONSTRAINT orders_display_number_per_day_unique
    UNIQUE (display_order_date, display_order_number);

CREATE OR REPLACE FUNCTION public.assign_daily_display_order_number()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  local_order_date DATE;
  allocated_number INTEGER;
BEGIN
  IF NEW.created_at IS NULL THEN
    NEW.created_at := CURRENT_TIMESTAMP AT TIME ZONE 'UTC';
  END IF;

  local_order_date :=
    (NEW.created_at AT TIME ZONE 'UTC'
      AT TIME ZONE 'Asia/Manila')::DATE;

  INSERT INTO public.daily_order_counters AS counter
    (order_date, last_number)
  VALUES (local_order_date, 1)
  ON CONFLICT (order_date)
  DO UPDATE SET last_number = counter.last_number + 1
  RETURNING last_number INTO allocated_number;

  NEW.display_order_date := local_order_date;
  NEW.display_order_number := allocated_number;

  RETURN NEW;
END;
$$;

CREATE TRIGGER orders_assign_daily_display_number
BEFORE INSERT ON public.orders
FOR EACH ROW
EXECUTE FUNCTION public.assign_daily_display_order_number();
`;
let adminPool;
let hostPort;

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
      `Docker command failed with exit code ${result.status}: ${result.stderr.trim()}`,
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

async function waitForPostgres() {
  let lastError;
  for (let attempt = 0; attempt < 60; attempt += 1) {
    const probe = new Pool({
      host: "127.0.0.1",
      port: hostPort,
      database: "postgres",
      user: "postgres",
      password: postgresPassword,
      connectionTimeoutMillis: 1000,
      max: 1,
    });
    try {
      const result = await probe.query(
        "SELECT current_database(), current_setting('server_version_num')",
      );
      if (result.rows[0].current_database === "postgres"
          && result.rows[0].current_setting.startsWith("18")) {
        return;
      }
    } catch (error) {
      lastError = error;
    } finally {
      await probe.end();
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error(
    `The disposable PostgreSQL container did not become ready: ${lastError?.message || "unknown connection error"}`,
  );
}

async function startDisposablePostgres() {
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

  const identity = docker([
    "inspect",
    "--format",
    `{{.Id}}|{{.Config.Image}}|{{.State.Running}}|{{index .Config.Labels "${containerLabel}"}}`,
    containerName,
  ]).stdout.split("|");
  assert.ok(identity[0], "Docker should return a container ID");
  assert.equal(identity[1], "postgres:18");
  assert.equal(identity[2], "true");
  assert.equal(identity[3], runId);

  const publishedPort = docker(["port", containerName, "5432/tcp"]).stdout;
  const portMatch = publishedPort.match(/^127\.0\.0\.1:(\d+)$/);
  assert.ok(portMatch, `PostgreSQL must bind only to loopback: ${publishedPort}`);
  hostPort = Number(portMatch[1]);

  await waitForPostgres();
  adminPool = new Pool({
    host: "127.0.0.1",
    port: hostPort,
    database: "postgres",
    user: "postgres",
    password: postgresPassword,
    connectionTimeoutMillis: 3000,
    max: 30,
  });
  pools.add(adminPool);
  const result = await adminPool.query(
    "SELECT current_database() AS database, current_setting('server_version_num') AS version",
  );
  assert.equal(result.rows[0].database, "postgres");
  assert.equal(result.rows[0].version.slice(0, 2), "18");
}

async function createDatabase(suffix) {
  const database = `dmfk1_${runId}_${suffix}`;
  assert.ok(database.length <= 63);
  assert.notEqual(database, "dmf_kiosk");
  assert.notEqual(database, "dmf_test");

  const identity = await adminPool.query("SELECT current_database()");
  assert.equal(identity.rows[0].current_database, "postgres");
  await adminPool.query(`CREATE DATABASE ${quoteIdentifier(database)}`);

  const pool = new Pool({
    host: "127.0.0.1",
    port: hostPort,
    database,
    user: "postgres",
    password: postgresPassword,
    connectionTimeoutMillis: 3000,
    max: 30,
  });
  pools.add(pool);
  await verifyDatabaseIdentity(pool, database);
  return { database, pool };
}

async function verifyDatabaseIdentity(pool, expectedDatabase) {
  assert.notEqual(expectedDatabase, "dmf_kiosk");
  assert.notEqual(expectedDatabase, "dmf_test");
  const result = await pool.query(
    "SELECT current_database() AS database, current_setting('server_version_num') AS version",
  );
  assert.equal(result.rows[0].database, expectedDatabase);
  assert.ok(result.rows[0].database.startsWith(`dmfk1_${runId}_`));
  assert.equal(result.rows[0].version.slice(0, 2), "18");
}

async function createLegacySchema(pool) {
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
      id INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
      order_number VARCHAR(30) NOT NULL UNIQUE,
      order_type VARCHAR(20) NOT NULL,
      order_status VARCHAR(30) NOT NULL DEFAULT 'PENDING',
      payment_status VARCHAR(30) NOT NULL DEFAULT 'PENDING',
      total_amount NUMERIC(10, 2) NOT NULL DEFAULT 0,
      created_at TIMESTAMP WITHOUT TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP WITHOUT TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE public.order_items (
      id INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
      order_id INTEGER NOT NULL REFERENCES public.orders(id),
      product_id INTEGER NOT NULL REFERENCES public.products(id),
      quantity INTEGER NOT NULL,
      unit_price NUMERIC(10, 2) NOT NULL,
      subtotal NUMERIC(10, 2) NOT NULL
    );

    CREATE TABLE public.payments (
      id INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
      order_id INTEGER NOT NULL REFERENCES public.orders(id),
      payment_method VARCHAR(30) NOT NULL,
      amount NUMERIC(10, 2) NOT NULL,
      payment_status VARCHAR(20) NOT NULL DEFAULT 'PENDING',
      reference_number VARCHAR(100),
      paid_at TIMESTAMP WITHOUT TIME ZONE,
      created_at TIMESTAMP WITHOUT TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
  `);

  const products = [
    [1, "Cheese Pizza (Slice)", "Pizza", "59.00"],
    [2, "Cheese Pizza (Whole)", "Pizza", "499.00"],
    [3, "Pepperoni Pizza (Slice)", "Pizza", "69.00"],
    [4, "Pepperoni Pizza (Whole)", "Pizza", "549.00"],
    [5, "Hawaiian Pizza (Slice)", "Pizza", "79.00"],
    [6, "Hawaiian Pizza (Whole)", "Pizza", "599.00"],
    [7, "All-Meat Pizza (Slice)", "Pizza", "79.00"],
    [8, "All-Meat Pizza (Whole)", "Pizza", "599.00"],
    [9, "Regular Fries", "Fries", "89.00"],
    [10, "Cheese Fries", "Fries", "119.00"],
    [11, "Bacon Cheese Fries", "Fries", "149.00"],
    [12, "Classic Cheeseburger", "Burgers", "129.00"],
    [13, "Double Cheeseburger", "Burgers", "179.00"],
    [14, "Crispy Chicken Burger", "Burgers", "149.00"],
    [15, "Soft Drink", "Drinks", "59.00"],
    [16, "Iced Tea", "Drinks", "59.00"],
    [17, "Lemonade", "Drinks", "69.00"],
    [18, "Water", "Drinks", "35.00"],
    [19, "Burger Combo", "Combos", "179.00"],
    [20, "Barkada Combo - Choose 2 Whole Pizzas", "Combos", "899.00"],
  ];

  for (const [id, name, category, price] of products) {
    await pool.query(
      `INSERT INTO public.products
        (id, name, category, price, image_url, is_available)
       VALUES ($1, $2, $3, $4, NULL, TRUE)`,
      [id, name, category, price],
    );
  }
}
async function seedSyntheticRecords(pool, { paid = false, orderCount = 3 } = {}) {
  const orders = [];
  for (let index = 1; index <= orderCount; index += 1) {
    const orderNumber = `SYN-${String(index).padStart(3, "0")}`;
    const paymentStatus = paid && index === 1 ? "PAID" : "PENDING";
    const createdAt = `2026-01-0${index} 15:00:00`;
    const order = await pool.query(
      `INSERT INTO public.orders
         (order_number, order_type, order_status, payment_status, total_amount, created_at, updated_at)
       VALUES ($1, 'DINE_IN', 'READY', $2, 100, $3, $3)
       RETURNING id`,
      [orderNumber, paymentStatus, createdAt],
    );
    const orderId = order.rows[0].id;
    orders.push(orderId);
    await pool.query(
      `INSERT INTO public.order_items (order_id, product_id, quantity, unit_price, subtotal)
       VALUES ($1, $2, 2, 50, 100)`,
      [orderId, index],
    );
    await pool.query(
      `INSERT INTO public.payments
         (order_id, payment_method, amount, payment_status, created_at)
       VALUES ($1, 'CASH', 100, $2, $3)`,
      [orderId, paymentStatus, createdAt],
    );
  }
  return orders;
}

async function applyMigrationsThrough008(pool, { legacyMigration005 = false } = {}) {
  await pool.query(`
    CREATE TABLE public.schema_migrations (
      version TEXT PRIMARY KEY,
      filename TEXT NOT NULL,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
    )
  `);
  const filenames = (await readdir(migrationsDirectory))
    .filter((filename) => /^\d+_.+\.sql$/.test(filename))
    .sort((left, right) => Number(left.match(/^\d+/)[0]) - Number(right.match(/^\d+/)[0]))
    .filter((filename) => Number(filename.match(/^\d+/)[0]) <= 8);

  for (const filename of filenames) {
    const version = String(Number(filename.match(/^\d+/)[0]));
    const sql = version === "5" && legacyMigration005
      ? legacyHistoricalBackfillMigration005
      : await readFile(path.join(migrationsDirectory, filename), "utf8");
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(sql);
      if (version === "1") {
        await client.query(
          `UPDATE public.payments
           SET amount_received = amount, change_amount = 0
           WHERE UPPER(BTRIM(payment_status)) = 'PAID'
             AND UPPER(BTRIM(payment_method)) = 'CASH'`,
        );
      }
      await client.query(
        "INSERT INTO public.schema_migrations (version, filename) VALUES ($1, $2)",
        [version, filename],
      );
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }
  const ledger = await pool.query(
    "SELECT version FROM public.schema_migrations ORDER BY version::integer",
  );
  assert.deepEqual(ledger.rows.map((row) => row.version), ["1", "2", "3", "4", "5", "6", "7", "8"]);
}

function runMigrationRunner(database) {
  const environment = {
    ...process.env,
    DB_HOST: "127.0.0.1",
    DB_PORT: String(hostPort),
    DB_NAME: database,
    DB_USER: "postgres",
    DB_PASSWORD: postgresPassword,
    DOTENV_CONFIG_OVERRIDE: "false",
  };
  const result = spawnSync(
    process.execPath,
    [path.join(backendDirectory, "migrate.js")],
    {
      cwd: backendDirectory,
      env: environment,
      encoding: "utf8",
      windowsHide: true,
      timeout: 120000,
    },
  );
  if (result.error) throw new Error(`Migration runner could not start: ${result.error.message}`);
  return {
    status: result.status,
    stdout: result.stdout,
    stderr: result.stderr,
  };
}

async function snapshotPreservedData(pool) {
  const orders = await pool.query(`
    SELECT COALESCE(
      jsonb_agg(
        (to_jsonb(order_row) - 'display_order_date' - 'display_order_number')
        ORDER BY order_row.id
      ),
      '[]'::jsonb
    ) AS rows
    FROM public.orders AS order_row
  `);
  const items = await pool.query(`
    SELECT COALESCE(jsonb_agg(to_jsonb(item_row) ORDER BY item_row.id), '[]'::jsonb) AS rows
    FROM public.order_items AS item_row
  `);
  const payments = await pool.query(`
    SELECT COALESCE(jsonb_agg(to_jsonb(payment_row) ORDER BY payment_row.id), '[]'::jsonb) AS rows
    FROM public.payments AS payment_row
  `);
  return {
    orders: orders.rows[0].rows,
    items: items.rows[0].rows,
    payments: payments.rows[0].rows,
  };
}

async function snapshotLegacyRecords(pool) {
  const orders = await pool.query(`
    SELECT COALESCE(
      jsonb_agg(
        jsonb_build_object(
          'id', id,
          'order_number', order_number,
          'order_type', order_type,
          'order_status', order_status,
          'payment_status', payment_status,
          'total_amount', total_amount,
          'created_at', created_at,
          'updated_at', updated_at
        ) ORDER BY id
      ),
      '[]'::jsonb
    ) AS rows
    FROM public.orders
  `);
  const items = await pool.query(`
    SELECT COALESCE(
      jsonb_agg(
        jsonb_build_object(
          'id', id,
          'order_id', order_id,
          'product_id', product_id,
          'quantity', quantity,
          'unit_price', unit_price,
          'subtotal', subtotal
        ) ORDER BY id
      ),
      '[]'::jsonb
    ) AS rows
    FROM public.order_items
  `);
  const payments = await pool.query(`
    SELECT COALESCE(
      jsonb_agg(
        jsonb_build_object(
          'id', id,
          'order_id', order_id,
          'payment_method', payment_method,
          'amount', amount,
          'payment_status', payment_status,
          'reference_number', reference_number,
          'paid_at', paid_at,
          'created_at', created_at
        ) ORDER BY id
      ),
      '[]'::jsonb
    ) AS rows
    FROM public.payments
  `);
  return {
    orders: orders.rows[0].rows,
    items: items.rows[0].rows,
    payments: payments.rows[0].rows,
  };
}

async function insertOrder(pool, orderNumber, createdAt) {
  return pool.query(
    `INSERT INTO public.orders (order_number, order_type, created_at)
     VALUES ($1, 'DINE_IN', $2)
     RETURNING id, created_at, display_order_date::text AS display_order_date,
               display_order_number`,
    [orderNumber, createdAt],
  );
}

async function assertMigrationLedger(pool, expectedVersions) {
  const result = await pool.query(
    "SELECT version FROM public.schema_migrations ORDER BY version::integer",
  );
  assert.deepEqual(result.rows.map((row) => row.version), expectedVersions);
}

test(
  "Migration 009 is safe on disposable PostgreSQL 18 databases",
  { timeout: 180000 },
  async (t) => {
    t.after(async () => {
      let cleanupError;
      for (const pool of pools) {
        try {
          await pool.end();
        } catch (error) {
          cleanupError = cleanupError || error;
        }
      }
      try {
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
          docker(["rm", "--force", "--volumes", containerName]);
        }
      } catch (error) {
        cleanupError = cleanupError || error;
      }
      if (cleanupError) throw cleanupError;
    });

    await startDisposablePostgres();

    await t.test("future-only Migration 005 leaves existing orders unnumbered", async () => {
      const target = await createDatabase("future-only-005");
      await createLegacySchema(target.pool);
      await seedSyntheticRecords(target.pool, { orderCount: 3 });
      await applyMigrationsThrough008(target.pool);

      const historical = await target.pool.query(`
        SELECT count(*)::integer AS total,
               count(*) FILTER (
                 WHERE display_order_date IS NULL AND display_order_number IS NULL
               )::integer AS null_pairs,
               count(*) FILTER (
                 WHERE display_order_date IS NOT NULL OR display_order_number IS NOT NULL
               )::integer AS assigned_pairs
        FROM public.orders
      `);
      assert.equal(historical.rows[0].total, 3);
      assert.equal(historical.rows[0].null_pairs, 3);
      assert.equal(historical.rows[0].assigned_pairs, 0);
      const emptyCounters = await target.pool.query(
        "SELECT count(*)::integer AS count FROM public.daily_order_counters",
      );
      assert.equal(emptyCounters.rows[0].count, 0);

      const first = await insertOrder(target.pool, "FUTURE-005-FIRST", "2031-02-03 10:00:00");
      const second = await insertOrder(target.pool, "FUTURE-005-SECOND", "2031-02-03 11:00:00");
      const nextDate = await insertOrder(target.pool, "FUTURE-005-NEXT-DATE", "2031-02-03 16:00:00");
      assert.deepEqual(
        [first.rows[0].display_order_date, first.rows[0].display_order_number],
        ["2031-02-03", 1],
      );
      assert.deepEqual(
        [second.rows[0].display_order_date, second.rows[0].display_order_number],
        ["2031-02-03", 2],
      );
      assert.deepEqual(
        [nextDate.rows[0].display_order_date, nextDate.rows[0].display_order_number],
        ["2031-02-04", 1],
      );
    });

    await t.test("fresh migrations 001–012 preserve synthetic source rows", async () => {
      const { database, pool } = await createDatabase("fresh");
      await createLegacySchema(pool);
      const orderIds = await seedSyntheticRecords(pool, { orderCount: 2 });
      const before = await snapshotLegacyRecords(pool);

      const result = runMigrationRunner(database);
      assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
      await verifyDatabaseIdentity(pool, database);
      await assertMigrationLedger(pool, ["1", "2", "3", "4", "5", "6", "7", "8", "9", "10", "11", "12"]);
      assert.deepEqual(await snapshotLegacyRecords(pool), before);

      const orders = await pool.query(
        `SELECT id, display_order_date, display_order_number
         FROM public.orders ORDER BY id`,
      );
      assert.deepEqual(orders.rows.map((row) => row.id), orderIds);
      assert.ok(orders.rows.every(
        (row) => row.display_order_date === null && row.display_order_number === null,
      ));
      const counters = await pool.query("SELECT count(*)::integer AS count FROM public.daily_order_counters");
      assert.equal(counters.rows[0].count, 0);

      const columns = await pool.query(`
        SELECT column_name, is_nullable
        FROM information_schema.columns
        WHERE table_schema = 'public'
          AND table_name = 'orders'
          AND column_name IN ('display_order_date', 'display_order_number')
      `);
      assert.deepEqual(
        Object.fromEntries(columns.rows.map((row) => [row.column_name, row.is_nullable])),
        { display_order_date: "YES", display_order_number: "YES" },
      );
    });

    let upgradePool;
    await t.test("upgrading 001–012 retires numbers and preserves collection audit", async () => {
      const target = await createDatabase("upgrade");
      upgradePool = target.pool;
      await createLegacySchema(upgradePool);
      const orderIds = await seedSyntheticRecords(upgradePool, { paid: true, orderCount: 3 });
      await applyMigrationsThrough008(upgradePool, { legacyMigration005: true });

      const staff = await upgradePool.query(
        `INSERT INTO public.staff_users (username, display_name, password_hash, role)
         VALUES ('synthetic.cashier', 'Synthetic Cashier', '$2synthetic', 'CASHIER')
         RETURNING id`,
      );
      const collectedAt = "2026-02-05T07:08:09.000Z";
      await upgradePool.query(
        `UPDATE public.orders
         SET order_status = 'COLLECTED',
             collected_at = $1,
             collected_by_staff_user_id = $2
         WHERE id = $3`,
        [collectedAt, staff.rows[0].id, orderIds[0]],
      );
      const before = await snapshotPreservedData(upgradePool);
      const numberedBefore = await upgradePool.query(`
        SELECT count(*)::integer AS orders_with_numbers,
               (SELECT count(*)::integer FROM public.daily_order_counters) AS counter_rows
        FROM public.orders
        WHERE display_order_date IS NOT NULL AND display_order_number IS NOT NULL
      `);
      assert.equal(numberedBefore.rows[0].orders_with_numbers, 3);
      assert.ok(numberedBefore.rows[0].counter_rows > 0);

      const result = runMigrationRunner(target.database);
      assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
      await verifyDatabaseIdentity(upgradePool, target.database);
      await assertMigrationLedger(upgradePool, ["1", "2", "3", "4", "5", "6", "7", "8", "9", "10", "11", "12"]);
      assert.deepEqual(await snapshotPreservedData(upgradePool), before);

      const orders = await upgradePool.query(`
        SELECT count(*)::integer AS total,
               count(*) FILTER (
                 WHERE display_order_date IS NULL AND display_order_number IS NULL
               )::integer AS null_pairs,
               count(*) FILTER (
                 WHERE (display_order_date IS NULL) <> (display_order_number IS NULL)
               )::integer AS partial_pairs,
               count(*) FILTER (
                 WHERE order_status = 'COLLECTED'
                   AND collected_at = $1
                   AND collected_by_staff_user_id = $2
               )::integer AS preserved_collection_audit
        FROM public.orders
      `, [collectedAt, staff.rows[0].id]);
      assert.equal(orders.rows[0].total, 3);
      assert.equal(orders.rows[0].null_pairs, 3);
      assert.equal(orders.rows[0].partial_pairs, 0);
      assert.equal(orders.rows[0].preserved_collection_audit, 1);
      const counters = await upgradePool.query(
        "SELECT count(*)::integer AS count FROM public.daily_order_counters",
      );
      assert.equal(counters.rows[0].count, 0);
    });

    await t.test("a later migration failure leaves committed Migration 005 future-only", async () => {
      const target = await createDatabase("later-migration-failure");
      await createLegacySchema(target.pool);
      await seedSyntheticRecords(target.pool, { orderCount: 3 });
      await target.pool.query(
        "ALTER TABLE public.orders ADD COLUMN created_by_staff_user_id INTEGER",
      );

      const result = runMigrationRunner(target.database);
      assert.notEqual(result.status, 0);
      assert.match(`${result.stdout}\n${result.stderr}`, /created_by_staff_user_id.*already exists/i);
      await assertMigrationLedger(target.pool, ["1", "2", "3", "4", "5"]);

      const orders = await target.pool.query(`
        SELECT count(*)::integer AS total,
               count(*) FILTER (
                 WHERE display_order_date IS NULL AND display_order_number IS NULL
               )::integer AS null_pairs
        FROM public.orders
      `);
      assert.equal(orders.rows[0].total, 3);
      assert.equal(orders.rows[0].null_pairs, 3);
      const counters = await target.pool.query(
        "SELECT count(*)::integer AS count FROM public.daily_order_counters",
      );
      assert.equal(counters.rows[0].count, 0);
    });

    await t.test("NULL pairs, pair checks, positivity, and uniqueness are enforced", async () => {
      await verifyDatabaseIdentity(upgradePool, `dmfk1_${runId}_upgrade`);
      const legacyRows = await upgradePool.query(`
        SELECT count(*)::integer AS count
        FROM public.orders
        WHERE display_order_date IS NULL AND display_order_number IS NULL
      `);
      assert.equal(legacyRows.rows[0].count, 3);

      await assert.rejects(
        upgradePool.query(
          `UPDATE public.orders SET display_order_date = DATE '2031-05-01' WHERE id = $1`,
          [1],
        ),
        (error) => error.code === "23514"
          && error.constraint === "orders_display_number_pair_check",
      );
      await assert.rejects(
        upgradePool.query(
          `UPDATE public.orders
           SET display_order_date = DATE '2031-05-01', display_order_number = 0
           WHERE id = $1`,
          [1],
        ),
        (error) => error.code === "23514"
          && error.constraint === "orders_display_number_positive",
      );
      await upgradePool.query(
        `UPDATE public.orders
         SET display_order_date = DATE '2031-05-02', display_order_number = 1
         WHERE id = $1`,
        [1],
      );
      await assert.rejects(
        upgradePool.query(
          `UPDATE public.orders
           SET display_order_date = DATE '2031-05-02', display_order_number = 1
           WHERE id = $1`,
          [2],
        ),
        (error) => error.code === "23505"
          && error.constraint === "orders_display_number_per_day_unique",
      );
      await upgradePool.query(
        `UPDATE public.orders
         SET display_order_date = NULL, display_order_number = NULL
         WHERE id = $1`,
        [1],
      );
    });

    await t.test("first new order starts at 001 and concurrent orders stay sequential", async () => {
      const first = await insertOrder(upgradePool, "FUTURE-FIRST", "2031-02-03 10:00:00");
      assert.equal(first.rows[0].display_order_date, "2031-02-03");
      assert.equal(first.rows[0].display_order_number, 1);

      const concurrentCount = 24;
      const inserted = await Promise.all(
        Array.from({ length: concurrentCount }, (_, index) =>
          insertOrder(
            upgradePool,
            `FUTURE-CONCURRENT-${String(index).padStart(2, "0")}`,
            "2031-04-04 04:00:00",
          )),
      );
      const numbers = inserted.map((result) => result.rows[0].display_order_number).sort((a, b) => a - b);
      assert.deepEqual(numbers, Array.from({ length: concurrentCount }, (_, index) => index + 1));
      assert.ok(inserted.every((result) => result.rows[0].display_order_date === "2031-04-04"));
    });

    await t.test("Manila midnight boundary assigns each local date independently", async () => {
      const beforeMidnight = await insertOrder(
        upgradePool,
        "MANILA-MIDNIGHT-BEFORE",
        "2031-03-01 15:59:59",
      );
      const atMidnight = await insertOrder(
        upgradePool,
        "MANILA-MIDNIGHT-AT",
        "2031-03-01 16:00:00",
      );
      assert.equal(beforeMidnight.rows[0].display_order_date, "2031-03-01");
      assert.equal(beforeMidnight.rows[0].display_order_number, 1);
      assert.equal(atMidnight.rows[0].display_order_date, "2031-03-02");
      assert.equal(atMidnight.rows[0].display_order_number, 1);
    });

    await t.test("UTC default is stable when the session timezone is not UTC", async () => {
      const client = await upgradePool.connect();
      try {
        await client.query("SET TIME ZONE 'America/Los_Angeles'");
        const inserted = await client.query(`
          WITH created AS (
            INSERT INTO public.orders (order_number, order_type)
            VALUES ('UTC-DEFAULT-TZ-CHECK', 'DINE_IN')
            RETURNING created_at, display_order_date
          )
          SELECT created_at,
                 abs(extract(epoch FROM (
                   created_at - (statement_timestamp() AT TIME ZONE 'UTC')
                 ))) AS utc_delta_seconds,
                 (created_at AT TIME ZONE 'UTC'
                   AT TIME ZONE 'Asia/Manila')::date::text AS expected_manila_date,
                 display_order_date::text AS display_order_date
          FROM created
        `);
        assert.ok(Number(inserted.rows[0].utc_delta_seconds) < 5);
        assert.equal(
          inserted.rows[0].display_order_date,
          inserted.rows[0].expected_manila_date,
        );
      } finally {
        await client.query("RESET TIME ZONE");
        client.release();
      }
    });

    await t.test("failed migration rolls back all 009 changes and its ledger entry", async () => {
      const target = await createDatabase("rollback");
      await createLegacySchema(target.pool);
      await seedSyntheticRecords(target.pool, { paid: true, orderCount: 2 });
      await applyMigrationsThrough008(target.pool, { legacyMigration005: true });

      const staff = await target.pool.query(
        `INSERT INTO public.staff_users (username, display_name, password_hash, role)
         VALUES ('synthetic.rollback', 'Synthetic Rollback', '$2synthetic', 'CASHIER')
         RETURNING id`,
      );
      const collectedAt = "2026-02-06T08:09:10.000Z";
      await target.pool.query(
        `UPDATE public.orders
         SET order_status = 'COLLECTED',
             collected_at = $1,
             collected_by_staff_user_id = $2
         WHERE id = 1`,
        [collectedAt, staff.rows[0].id],
      );
      await target.pool.query(`
        CREATE FUNCTION public.reject_migration_009_for_test()
        RETURNS TRIGGER
        LANGUAGE plpgsql
        AS $$
        BEGIN
          IF NEW.version = '9' THEN
            RAISE EXCEPTION 'injected migration 009 ledger failure';
          END IF;
          RETURN NEW;
        END;
        $$;

        CREATE TRIGGER reject_migration_009_for_test
        BEFORE INSERT ON public.schema_migrations
        FOR EACH ROW
        EXECUTE FUNCTION public.reject_migration_009_for_test();
      `);

      const beforeOrders = await target.pool.query(`
        SELECT COALESCE(jsonb_agg(to_jsonb(order_row) ORDER BY id), '[]'::jsonb) AS rows
        FROM public.orders AS order_row
      `);
      assert.ok(beforeOrders.rows[0].rows.every(
        (row) => row.display_order_date !== null && row.display_order_number !== null,
      ));
      const beforeCounters = await target.pool.query(
        "SELECT COALESCE(jsonb_agg(to_jsonb(counter_row) ORDER BY order_date), '[]'::jsonb) AS rows FROM public.daily_order_counters AS counter_row",
      );
      assert.ok(beforeCounters.rows[0].rows.length > 0);
      const beforePayments = await target.pool.query(`
        SELECT COALESCE(jsonb_agg(to_jsonb(payment_row) ORDER BY id), '[]'::jsonb) AS rows
        FROM public.payments AS payment_row
      `);
      const beforeCollectionAudit = await target.pool.query(`
        SELECT id, collected_at, collected_by_staff_user_id
        FROM public.orders
        WHERE order_status = 'COLLECTED'
        ORDER BY id
      `);
      assert.deepEqual(beforeCollectionAudit.rows, [{
        id: 1,
        collected_at: new Date(collectedAt),
        collected_by_staff_user_id: staff.rows[0].id,
      }]);
      const beforeDefault = await target.pool.query(`
        SELECT column_default, is_nullable
        FROM information_schema.columns
        WHERE table_schema = 'public'
          AND table_name = 'orders'
          AND column_name = 'created_at'
      `);
      const beforeDisplayNullability = await target.pool.query(`
        SELECT column_name, is_nullable
        FROM information_schema.columns
        WHERE table_schema = 'public'
          AND table_name = 'orders'
          AND column_name IN ('display_order_date', 'display_order_number')
        ORDER BY column_name
      `);

      const result = runMigrationRunner(target.database);
      assert.notEqual(result.status, 0);
      assert.match(`${result.stdout}\n${result.stderr}`, /injected migration 009 ledger failure/i);
      await verifyDatabaseIdentity(target.pool, target.database);
      await assertMigrationLedger(target.pool, ["1", "2", "3", "4", "5", "6", "7", "8"]);

      const afterOrders = await target.pool.query(`
        SELECT COALESCE(jsonb_agg(to_jsonb(order_row) ORDER BY id), '[]'::jsonb) AS rows
        FROM public.orders AS order_row
      `);
      const afterCounters = await target.pool.query(
        "SELECT COALESCE(jsonb_agg(to_jsonb(counter_row) ORDER BY order_date), '[]'::jsonb) AS rows FROM public.daily_order_counters AS counter_row",
      );
      const afterPayments = await target.pool.query(`
        SELECT COALESCE(jsonb_agg(to_jsonb(payment_row) ORDER BY id), '[]'::jsonb) AS rows
        FROM public.payments AS payment_row
      `);
      const afterCollectionAudit = await target.pool.query(`
        SELECT id, collected_at, collected_by_staff_user_id
        FROM public.orders
        WHERE order_status = 'COLLECTED'
        ORDER BY id
      `);
      const afterDefault = await target.pool.query(`
        SELECT column_default, is_nullable
        FROM information_schema.columns
        WHERE table_schema = 'public'
          AND table_name = 'orders'
          AND column_name = 'created_at'
      `);
      const afterDisplayNullability = await target.pool.query(`
        SELECT column_name, is_nullable
        FROM information_schema.columns
        WHERE table_schema = 'public'
          AND table_name = 'orders'
          AND column_name IN ('display_order_date', 'display_order_number')
        ORDER BY column_name
      `);
      assert.deepEqual(afterOrders.rows[0].rows, beforeOrders.rows[0].rows);
      assert.deepEqual(afterCounters.rows[0].rows, beforeCounters.rows[0].rows);
      assert.deepEqual(afterPayments.rows[0].rows, beforePayments.rows[0].rows);
      assert.deepEqual(afterCollectionAudit.rows, beforeCollectionAudit.rows);
      assert.deepEqual(afterDefault.rows, beforeDefault.rows);
      assert.deepEqual(afterDisplayNullability.rows, beforeDisplayNullability.rows);
      assert.deepEqual(afterDisplayNullability.rows, [
        { column_name: "display_order_date", is_nullable: "NO" },
        { column_name: "display_order_number", is_nullable: "NO" },
      ]);
      const pairConstraint = await target.pool.query(`
        SELECT count(*)::integer AS count
        FROM pg_constraint
        WHERE conrelid = 'public.orders'::regclass
          AND conname = 'orders_display_number_pair_check'
      `);
      assert.equal(pairConstraint.rows[0].count, 0);
      const versionNine = await target.pool.query(
        "SELECT count(*)::integer AS count FROM public.schema_migrations WHERE version = '9'",
      );
      assert.equal(versionNine.rows[0].count, 0);
    });
  },
);
