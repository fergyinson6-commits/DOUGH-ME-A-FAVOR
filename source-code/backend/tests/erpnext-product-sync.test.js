"use strict";

const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const http = require("node:http");
const { test } = require("node:test");

const { createApp } = require("../server");
const { makeCsrfToken } = require("../auth");
const {
  EXPECTED_INTEGRATION_USER,
} = require("../erpnext/service");

const AS_OF_DATE = "2026-12-16";

const PRODUCTS = [
  [1, "Cheese Pizza (Slice)", "Pizza", 59, "CHEESE-PIZZA-SLICE"],
  [2, "Cheese Pizza (Whole)", "Pizza", 499, "CHEESE-PIZZA-WHOLE"],
  [3, "Pepperoni Pizza (Slice)", "Pizza", 69, "PEPPERONI-PIZZA-SLICE"],
  [4, "Pepperoni Pizza (Whole)", "Pizza", 549, "PEPPERONI-PIZZA-WHOLE"],
  [5, "Hawaiian Pizza (Slice)", "Pizza", 79, "HAWAIIAN-PIZZA-SLICE"],
  [6, "Hawaiian Pizza (Whole)", "Pizza", 599, "HAWAIIAN-PIZZA-WHOLE"],
  [7, "All-Meat Pizza (Slice)", "Pizza", 79, "ALL-MEAT-PIZZA-SLICE"],
  [8, "All-Meat Pizza (Whole)", "Pizza", 599, "ALL-MEAT-PIZZA-WHOLE"],
  [9, "Regular Fries", "Fries", 89, "REGULAR-FRIES"],
  [10, "Cheese Fries", "Fries", 119, "CHEESE-FRIES"],
  [11, "Bacon Cheese Fries", "Fries", 149, "BACON-CHEESE-FRIES"],
  [12, "Classic Cheeseburger", "Burgers", 129, "CLASSIC-CHEESEBURGER"],
  [13, "Double Cheeseburger", "Burgers", 179, "DOUBLE-CHEESEBURGER"],
  [14, "Crispy Chicken Burger", "Burgers", 149, "CRISPY-CHICKEN-BURGER"],
  [15, "Soft Drink", "Drinks", 59, "SOFT-DRINK"],
  [16, "Iced Tea", "Drinks", 59, "ICED-TEA"],
  [17, "Lemonade", "Drinks", 69, "LEMONADE"],
  [18, "Water", "Drinks", 35, "WATER"],
  [19, "Burger Combo", "Combos", 179, "BURGER-COMBO"],
  [20, "Barkada Combo - Choose 2 Whole Pizzas", "Combos", 899, "BARKADA-COMBO"],
];

function makeProducts() {
  return PRODUCTS.map(([id, name, category, price, code]) => ({
    id,
    name,
    category,
    price: Number(price).toFixed(2),
    erpnext_item_code: code,
  }));
}

function createMockErpNextClient({
  changedPrices = {},
  invalidItemCode = null,
} = {}) {
  const products = makeProducts();

  return {
    async getLoggedInUser() {
      return EXPECTED_INTEGRATION_USER;
    },

    async getItems() {
      return products.map((product) => ({
        name: product.erpnext_item_code,
        item_name:
          product.erpnext_item_code === invalidItemCode
            ? "Unexpected Product Name"
            : product.name,
        item_group: product.category,
        stock_uom: "Nos",
        is_stock_item: 1,
        disabled: 0,
      }));
    },

    async getSellingPrices() {
      return products.map((product) => ({
        name: `PRICE-${product.erpnext_item_code}`,
        item_code: product.erpnext_item_code,
        price_list: "Standard Selling",
        price_list_rate:
          changedPrices[product.erpnext_item_code] ??
          Number(product.price),
        currency: "PHP",
        uom: "Nos",
        selling: 1,
        valid_from: "2026-12-14",
        valid_upto: null,
      }));
    },
  };
}

function createMockPool({
  failUpdate = false,
  failUpdateAt = null,
  changeBeforeLock = null,
} = {}) {
  const sessions = new Map();
  const products = makeProducts();
  const transactionProducts = makeProducts();
  const statements = [];

  let connectCount = 0;
  let releaseCount = 0;
  let committed = false;
  let rolledBack = false;
  let updateAttempts = 0;
  let transactionSnapshot = null;

  return {
    sessions,
    products,
    statements,

    get connectCount() {
      return connectCount;
    },

    get releaseCount() {
      return releaseCount;
    },

    get committed() {
      return committed;
    },

    get rolledBack() {
      return rolledBack;
    },

    get updateAttempts() {
      return updateAttempts;
    },

    async query(sql, values = []) {
      statements.push(sql);

      if (sql.includes("FROM public.staff_sessions AS s")) {
        const session = sessions.get(values[0]);
        return { rows: session ? [session] : [] };
      }

      if (sql.includes("FROM public.products")) {
        return { rows: products.map((product) => ({ ...product })) };
      }

      if (sql.includes("Asia/Manila")) {
        return { rows: [{ as_of_date: AS_OF_DATE }] };
      }

      throw new Error(`Unexpected pool query: ${sql}`);
    },

    async connect() {
      connectCount += 1;

      return {
        async query(sql, values = []) {
          statements.push(sql);

          if (sql === "BEGIN") {
            transactionSnapshot = products.map((product) => ({
              id: product.id,
              price: product.price,
            }));

            return { rows: [] };
          }

          if (sql === "COMMIT") {
            committed = true;
            transactionSnapshot = null;
            return { rows: [] };
          }

          if (sql === "ROLLBACK") {
            rolledBack = true;

            if (transactionSnapshot) {
              for (const snapshot of transactionSnapshot) {
                const product = products.find(
                  (item) => item.id === snapshot.id,
                );

                if (product) {
                  product.price = snapshot.price;
                }
              }
            }

            transactionSnapshot = null;
            return { rows: [] };
          }

          if (
            sql.includes("FROM public.products")
            && sql.includes("FOR UPDATE")
          ) {
            if (changeBeforeLock) {
              changeBeforeLock(transactionProducts);
            }

            return {
              rows: transactionProducts.map((product) => ({
                id: product.id,
                name: product.name,
                category: product.category,
                price: product.price,
                erpnext_item_code: product.erpnext_item_code,
              })),
            };
          }

          if (sql.includes("UPDATE public.products")) {
            updateAttempts += 1;

            if (
              failUpdate
              || updateAttempts === failUpdateAt
            ) {
              throw new Error("Simulated database update failure.");
            }

            const [id, code, price] = values;
            const product = products.find(
              (item) =>
                item.id === id
                && item.erpnext_item_code === code,
            );

            if (!product) {
              return { rowCount: 0, rows: [] };
            }

            product.price = Number(price).toFixed(2);
            return { rowCount: 1, rows: [] };
          }

          throw new Error(`Unexpected transaction query: ${sql}`);
        },

        release() {
          releaseCount += 1;
        },
      };
    },
  };
}
function createStaffCookie(pool, role) {
  const token = crypto.randomBytes(32).toString("base64url");
  const tokenHash = crypto
    .createHash("sha256")
    .update(token)
    .digest("hex");

  pool.sessions.set(tokenHash, {
    id: role === "ADMIN" ? 1 : 2,
    username: `${role.toLowerCase()}.test`,
    display_name: `Test ${role}`,
    role,
    token_hash: tokenHash,
    expires_at: new Date(Date.now() + 60_000),
  });

  return {
    cookie: `dmf_staff_session=${token}`,
    csrfToken: makeCsrfToken(token),
  };
}

async function startApp({
  pool = createMockPool(),
  erpNextClient = createMockErpNextClient(),
} = {}) {
  const app = createApp({
    pool,
    env: { NODE_ENV: "test" },
    erpNextClient,
  });

  const server = http.createServer(app);

  await new Promise((resolve, reject) => {
    server.once("listening", resolve);
    server.once("error", reject);
    server.listen(0, "127.0.0.1");
  });

  return {
    pool,
    server,
    baseUrl: `http://127.0.0.1:${server.address().port}`,
  };
}

async function closeServer(server) {
  await new Promise((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
}

async function syncRequest(baseUrl, credentials) {
  const headers = {
    Origin: "http://localhost",
    "Content-Type": "application/json",
  };

  if (credentials?.cookie) {
    headers.Cookie = credentials.cookie;
  }

  if (credentials?.csrfToken) {
    headers["X-CSRF-Token"] = credentials.csrfToken;
  }

  return fetch(`${baseUrl}/api/admin/erpnext/sync-products`, {
    method: "POST",
    headers,
    body: JSON.stringify({}),
  });
}

test("product sync requires ADMIN authentication", async (t) => {
  const context = await startApp();
  t.after(() => closeServer(context.server));

  const response = await syncRequest(context.baseUrl);

  assert.equal(response.status, 401);
});

test("product sync denies CASHIER access", async (t) => {
  const context = await startApp();
  t.after(() => closeServer(context.server));

  const credentials = createStaffCookie(context.pool, "CASHIER");
  const response = await syncRequest(context.baseUrl, credentials);

  assert.equal(response.status, 403);
});

test("product sync requires a valid CSRF token", async (t) => {
  const context = await startApp();
  t.after(() => closeServer(context.server));

  const credentials = createStaffCookie(context.pool, "ADMIN");
  const response = await syncRequest(context.baseUrl, {
    cookie: credentials.cookie,
    csrfToken: "invalid-token",
  });

  assert.equal(response.status, 403);
});

test("ADMIN syncs all 20 products and updates changed prices only", async (t) => {
  const context = await startApp({
    erpNextClient: createMockErpNextClient({
      changedPrices: {
        "CHEESE-PIZZA-SLICE": 65,
        "WATER": 40,
      },
    }),
  });
  t.after(() => closeServer(context.server));

  const credentials = createStaffCookie(context.pool, "ADMIN");
  const response = await syncRequest(context.baseUrl, credentials);
  const body = await response.json();

  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(body.status, "success");
  assert.equal(body.checked, 20);
  assert.equal(body.updated, 2);
  assert.equal(body.unchanged, 18);

  assert.equal(context.pool.products[0].price, "65.00");
  assert.equal(context.pool.products[17].price, "40.00");
  assert.equal(context.pool.products[1].price, "499.00");

  assert.equal(context.pool.committed, true);
  assert.equal(context.pool.rolledBack, false);
  assert.equal(context.pool.releaseCount, 1);

  assert.equal(
    context.pool.statements.some((sql) =>
      /UPDATE\s+(public\.)?(orders|order_items|payments)/i.test(sql),
    ),
    false,
  );
});

test("invalid ERPNext catalog does not update local prices", async (t) => {
  const context = await startApp({
    erpNextClient: createMockErpNextClient({
      invalidItemCode: "CHEESE-PIZZA-SLICE",
      changedPrices: { "WATER": 40 },
    }),
  });
  t.after(() => closeServer(context.server));

  const credentials = createStaffCookie(context.pool, "ADMIN");
  const response = await syncRequest(context.baseUrl, credentials);

  assert.equal(response.status, 502);
  assert.equal(context.pool.products[17].price, "35.00");
  assert.equal(context.pool.connectCount, 0);
});

test("product mapping changes during validation cause a conflict", async (t) => {
  const pool = createMockPool({
    changeBeforeLock(products) {
      products[0].name = "Changed Product Name";
    },
  });

  const context = await startApp({
    pool,
    erpNextClient: createMockErpNextClient({
      changedPrices: { "WATER": 40 },
    }),
  });
  t.after(() => closeServer(context.server));

  const credentials = createStaffCookie(context.pool, "ADMIN");
  const response = await syncRequest(context.baseUrl, credentials);

  assert.equal(response.status, 409);
  assert.equal(context.pool.products[17].price, "35.00");
  assert.equal(context.pool.rolledBack, true);
  assert.equal(context.pool.committed, false);
  assert.equal(context.pool.releaseCount, 1);
});

test("database update failure rolls back the transaction", async (t) => {
  const context = await startApp({
    pool: createMockPool({ failUpdate: true }),
    erpNextClient: createMockErpNextClient({
      changedPrices: { "WATER": 40 },
    }),
  });
  t.after(() => closeServer(context.server));

  const credentials = createStaffCookie(context.pool, "ADMIN");
  const response = await syncRequest(context.baseUrl, credentials);

  assert.equal(response.status, 500);
  assert.equal(context.pool.committed, false);
  assert.equal(context.pool.rolledBack, true);
  assert.equal(context.pool.releaseCount, 1);
});


test("database failure after a successful price update rolls back all prices", async (t) => {
  const pool = createMockPool({ failUpdateAt: 2 });

  const context = await startApp({
    pool,
    erpNextClient: createMockErpNextClient({
      changedPrices: {
        "CHEESE-PIZZA-SLICE": 65,
        "WATER": 40,
      },
    }),
  });
  t.after(() => closeServer(context.server));

  const originalPrices = makeProducts().map(({ id, price }) => ({
    id,
    price,
  }));

  const credentials = createStaffCookie(context.pool, "ADMIN");
  const response = await syncRequest(context.baseUrl, credentials);

  assert.equal(response.status, 500);
  assert.equal(context.pool.updateAttempts, 2);
  assert.equal(context.pool.rolledBack, true);
  assert.equal(context.pool.committed, false);
  assert.equal(context.pool.releaseCount, 1);

  assert.deepEqual(
    context.pool.products.map(({ id, price }) => ({ id, price })),
    originalPrices,
  );
});