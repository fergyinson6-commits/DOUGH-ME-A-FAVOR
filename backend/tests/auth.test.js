const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const http = require("node:http");
const { after, before, test } = require("node:test");
const bcrypt = require("bcryptjs");
const { createApp } = require("../server");

const POS_ORIGIN = "http://pos.test";
const KIOSK_ORIGIN = "http://kiosk.test";

function currentManilaDate() {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Manila",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date());
  const values = Object.fromEntries(parts.map(({ type, value }) => [type, value]));
  return `${values.year}-${values.month}-${values.day}`;
}

class MockPool {
  constructor(users) {
    this.users = users;
    this.sessions = new Map();
    this.products = [{
      id: 1,
      name: "Cheese Pizza (Slice)",
      category: "Pizza",
      price: "59.00",
      image_url: null,
      is_available: true,
    }];
    this.orders = [];
    this.items = [];
    this.payments = [];
    this.idempotency = new Map();
    this.nextOrderId = 1;
    this.nextItemId = 1;
    this.nextPaymentId = 1;
    this.staffUpdates = [];
    this.paymentQueries = [];
    this.cashierMetricsQueries = [];
    this.kitchenOrders = [];
    this.kitchenOrderQueries = [];
    this.kitchenBusinessDate = currentManilaDate();
    this.cashierMetrics = {
      settled_today: "123456789012345.67",
      business_date: "2026-11-30",
      next_refresh_at: new Date("2026-11-30T16:00:00.000Z"),
    };
  }

  async query(sql, values = []) {
    if (sql.includes("FROM manila_business_date AS day")) {
      this.kitchenOrderQueries.push({ sql, values });
      const eligibleOrders = this.kitchenOrders.filter((order) =>
        String(order.payment_status).trim().toUpperCase() === values[0]
        && values[1].includes(order.order_status)
        && order.display_order_date === this.kitchenBusinessDate);
      const rows = eligibleOrders.flatMap((order) => {
        const items = order.items.length > 0 ? order.items : [null];
        return items.map((item) => ({
          business_date: this.kitchenBusinessDate,
          display_order_date: order.display_order_date,
          display_order_number: order.display_order_number,
          order_type: order.order_type,
          created_at: order.created_at,
          order_status: order.order_status,
          item_name: item?.name ?? null,
          item_variation: item?.variation ?? "",
          item_quantity: item?.quantity ?? null,
          id: order.id,
          order_number: order.order_number,
          customer_name: order.customer_name,
          payment_reference: order.payment_reference,
          recorded_by_staff_user_id: order.recorded_by_staff_user_id,
          unit_price: item?.unit_price,
        }));
      });
      return {
        rows: rows.length > 0
          ? rows
          : [{
            business_date: this.kitchenBusinessDate,
            display_order_date: null,
            display_order_number: null,
            order_type: null,
            created_at: null,
            order_status: null,
            item_name: null,
            item_variation: "",
            item_quantity: null,
          }],
      };
    }
    if (sql.includes("FROM utc_bounds AS bounds") && sql.includes("SUM(payment.amount)")) {
      this.cashierMetricsQueries.push(sql);
      return { rows: [{ ...this.cashierMetrics }] };
    }
    if (sql.includes("FROM public.staff_users") && sql.includes("lower(username) = $1")) {
      const username = this.users.find(
        (user) => user.username.toLowerCase() === values[0] && user.is_active,
      );
      return { rows: username ? [{ ...username }] : [] };
    }
    if (sql.includes("FROM public.staff_sessions AS s")) {
      const session = this.sessions.get(values[0]);
      const user = session && this.users.find((candidate) => candidate.id === session.staff_user_id);
      if (!session || session.revoked_at || session.expires_at <= Date.now() || !user?.is_active) {
        return { rows: [] };
      }
      return {
        rows: [{
          id: user.id,
          username: user.username,
          display_name: user.display_name,
          role: user.role,
          token_hash: values[0],
          expires_at: new Date(session.expires_at),
        }],
      };
    }
    if (sql.includes("INSERT INTO public.staff_sessions")) {
      this.sessions.set(values[0], {
        staff_user_id: values[1],
        expires_at: Date.now() + Number(values[2]) * 60 * 60 * 1000,
        revoked_at: null,
      });
      return { rows: [{ expires_at: new Date(Date.now() + Number(values[2]) * 60 * 60 * 1000) }] };
    }
    if (sql.includes("UPDATE public.staff_sessions")) {
      const session = this.sessions.get(values[0]);
      if (session) session.revoked_at = Date.now();
      return { rows: [], rowCount: session ? 1 : 0 };
    }
    if (sql.includes("FROM public.staff_users") && sql.includes("ORDER BY id ASC")) {
      return {
        rows: this.users.map(({ password_hash, ...user }) => ({ ...user })),
      };
    }
    if (sql.includes("FROM products")) return { rows: this.products };
    throw new Error(`Unexpected pool query: ${sql}`);
  }

  async connect() {
    const staged = { orders: [], items: [], payments: [], orderUpdates: [], idempotency: [] };
    let active = false;
    return {
      query: async (sql, values = []) => {
        if (
          sql.includes("public.payments")
          || (sql.includes("public.orders") && sql.includes("FOR UPDATE"))
        ) {
          this.paymentQueries.push(sql);
        }
        if (sql === "BEGIN") {
          active = true;
          return { rows: [] };
        }
        if (sql === "COMMIT") {
          this.orders.push(...staged.orders);
          this.items.push(...staged.items);
          this.payments.push(...staged.payments);
          staged.orderUpdates.forEach(({ orderId, updates }) => {
            const order = this.orders.find((candidate) => candidate.id === orderId);
            if (order) Object.assign(order, updates);
          });
          staged.idempotency.forEach(([key, record]) => this.idempotency.set(key, record));
          active = false;
          return { rows: [] };
        }
        if (sql === "ROLLBACK") {
          staged.orders.length = 0;
          staged.items.length = 0;
          staged.payments.length = 0;
          staged.orderUpdates.length = 0;
          staged.idempotency.length = 0;
          active = false;
          return { rows: [] };
        }
        if (sql.includes("SELECT id FROM public.staff_users") && sql.includes("FOR UPDATE")) {
          return {
            rows: this.users
              .filter((user) => user.role === "ADMIN" && user.is_active)
              .map((user) => ({ id: user.id })),
          };
        }
        if (sql.includes("SELECT id, role, is_active, display_name")) {
          const user = this.users.find((candidate) => candidate.id === values[0]);
          return { rows: user ? [{
            id: user.id,
            role: user.role,
            is_active: user.is_active,
            display_name: user.display_name,
          }] : [] };
        }
        if (sql.includes("COUNT(*)::INTEGER AS count")) {
          return {
            rows: [{
              count: this.users.filter((user) => user.role === "ADMIN" && user.is_active).length,
            }],
          };
        }
        if (sql.includes("UPDATE public.staff_users")) {
          this.staffUpdates.push(values);
          const user = this.users.find((candidate) => candidate.id === values[0]);
          if (!user) return { rows: [], rowCount: 0 };
          [user.role, user.is_active, user.display_name] = values.slice(1);
          return { rows: [{ id: user.id }], rowCount: 1 };
        }
        if (sql.includes("FROM public.order_idempotency_keys") && sql.includes("FOR UPDATE")) {
          const record = this.idempotency.get(values[0]);
          return { rows: record ? [{ request_hash: record.request_hash }] : [] };
        }
        if (sql.includes("FROM public.order_idempotency_keys AS k")) {
          const record = this.idempotency.get(values[0]);
          const order = record && this.orders.find((candidate) => candidate.id === record.order_id);
          if (!order) return { rows: [] };
          return { rows: [order] };
        }
        if (sql.includes("FROM public.payments") && sql.includes("WHERE idempotency_key = $1")) {
          const payment = [...staged.payments, ...this.payments]
            .find((candidate) => candidate.idempotency_key === values[0]);
          return { rows: payment ? [{ ...payment }] : [] };
        }
        if (sql.includes("FROM public.orders") && sql.includes("WHERE order_number = $1")) {
          const order = [...staged.orders, ...this.orders]
            .find((candidate) => candidate.order_number === values[0]);
          return { rows: order ? [{ ...order }] : [] };
        }
        if (sql.includes("FROM public.orders") && sql.includes("WHERE id = $1")) {
          const order = [...staged.orders, ...this.orders]
            .find((candidate) => candidate.id === values[0]);
          if (!order) return { rows: [] };
          const updates = staged.orderUpdates.find((candidate) => candidate.orderId === order.id);
          return { rows: [{ ...order, ...(updates?.updates || {}) }] };
        }
        if (sql.includes("FROM products") && sql.includes("FOR SHARE")) {
          const product = this.products.find((candidate) => candidate.id === values[0]);
          return { rows: product ? [{ ...product }] : [] };
        }
        if (sql.includes("INSERT INTO orders")) {
          const row = {
            id: this.nextOrderId++,
            order_number: values[0],
            order_type: values[1],
            order_status: "PENDING",
            payment_status: "PENDING",
            payment_method: values[3],
            subtotal: values[4],
            total_amount: values[2],
            created_by_staff_user_id: values[5],
            created_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
          };
          staged.orders.push(row);
          return { rows: [row] };
        }
        if (sql.includes("INSERT INTO order_items")) {
          const row = {
            id: this.nextItemId++,
            order_id: values[0],
            product_id: values[1],
            product_name: values[2],
            variation: values[3],
            quantity: values[4],
            unit_price: values[5],
            subtotal: (Number(values[4]) * Number(values[5])).toFixed(2),
          };
          staged.items.push(row);
          return { rows: [row] };
        }
        if (sql.includes("INSERT INTO public.order_idempotency_keys")) {
          if (this.idempotency.has(values[0])) return { rows: [], rowCount: 0 };
          staged.idempotency.push([values[0], {
            request_hash: values[1],
            order_id: values[2],
          }]);
          return { rows: [{ idempotency_key: values[0] }], rowCount: 1 };
        }
        if (sql.includes("INSERT INTO public.payments")) {
          const knownPayments = [...staged.payments, ...this.payments];
          if (knownPayments.some((payment) => payment.idempotency_key === values[7])) {
            return { rows: [], rowCount: 0 };
          }
          if (knownPayments.some(
            (payment) => payment.order_id === values[0] && payment.payment_status === "PAID",
          )) {
            const error = new Error("duplicate paid payment");
            error.code = "23505";
            error.constraint = "payments_one_paid_per_order_idx";
            throw error;
          }
          if (
            values[1] === "GCASH"
            && knownPayments.some((payment) =>
              payment.payment_status === "PAID"
              && payment.payment_method === "GCASH"
              && payment.reference_number?.trim().toLowerCase() === values[3]?.trim().toLowerCase())
          ) {
            const error = new Error("duplicate GCash reference");
            error.code = "23505";
            error.constraint = "payments_gcash_reference_key";
            throw error;
          }
          const now = new Date().toISOString();
          const row = {
            id: this.nextPaymentId++,
            order_id: values[0],
            payment_method: values[1],
            amount: values[2],
            payment_status: "PAID",
            reference_number: values[3],
            paid_at: now,
            created_at: now,
            amount_received: values[4],
            change_amount: values[5],
            recorded_by_staff_user_id: values[6],
            idempotency_key: values[7],
            request_hash: values[8],
          };
          staged.payments.push(row);
          return { rows: [{ ...row }], rowCount: 1 };
        }
        if (sql.includes("UPDATE public.orders")) {
          const orderId = values[1];
          const order = [...staged.orders, ...this.orders]
            .find((candidate) => candidate.id === orderId);
          if (!order || order.payment_status !== "PENDING") return { rows: [], rowCount: 0 };
          const updates = {
            payment_status: "PAID",
            payment_method: values[0],
            updated_at: new Date().toISOString(),
          };
          staged.orderUpdates.push({ orderId, updates });
          return { rows: [{ id: orderId }], rowCount: 1 };
        }
        if (sql.includes("FROM public.payments") && sql.includes("WHERE order_id = $1")) {
          const rows = [...staged.payments, ...this.payments]
            .filter((payment) => payment.order_id === values[0])
            .sort((left, right) => right.id - left.id);
          return { rows };
        }
        if (sql.includes("SELECT id, order_id, product_id")) {
          const ids = values[0];
          return { rows: this.items.filter((item) => ids.includes(item.order_id)) };
        }
        if (sql.includes("FROM orders") && sql.includes("WHERE order_number = $1")) {
          const order = this.orders.find((candidate) => candidate.order_number === values[0]);
          return { rows: order ? [order] : [] };
        }
        if (sql.includes("FROM orders") && sql.includes("ORDER BY created_at DESC")) {
          return { rows: [...this.orders].reverse() };
        }
        throw new Error(`Unexpected client query (transaction ${active}): ${sql}`);
      },
      release() {},
    };
  }
}

let server;
let baseUrl;
let pool;
let cashierCookie;
let cashierCsrf;
let adminCookie;
let adminCsrf;

async function send(path, { origin = POS_ORIGIN, cookie, csrf, ...options } = {}) {
  const headers = new Headers(options.headers || {});
  if (!headers.has("X-Forwarded-Proto")) headers.set("X-Forwarded-Proto", "https");
  if (origin) headers.set("Origin", origin);
  if (cookie) headers.set("Cookie", cookie);
  if (csrf) headers.set("X-CSRF-Token", csrf);
  return fetch(`${baseUrl}${path}`, { ...options, headers });
}

async function login(username, password) {
  const response = await send("/api/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username, password }),
  });
  const result = await response.json();
  return { response, result, cookie: response.headers.get("set-cookie")?.split(";")[0] };
}

function addPendingOrder(id, orderNumber, total = "59.00") {
  const now = new Date().toISOString();
  const order = {
    id,
    order_number: orderNumber,
    order_type: "DINE_IN",
    order_status: "PENDING",
    payment_status: "PENDING",
    payment_method: "GCASH",
    subtotal: total,
    total_amount: total,
    created_at: now,
    updated_at: now,
  };
  pool.orders.push(order);
  return order;
}

before(async () => {
  const passwordHash = await bcrypt.hash("correct-horse-battery-9", 4);
  pool = new MockPool([
    {
      id: 1,
      username: "cashier1",
      display_name: "Test Cashier",
      password_hash: passwordHash,
      role: "CASHIER",
      is_active: true,
    },
    {
      id: 2,
      username: "admin1",
      display_name: "Test Admin",
      password_hash: passwordHash,
      role: "ADMIN",
      is_active: true,
    },
  ]);
  const app = createApp({
    pool,
    env: {
      NODE_ENV: "test",
      REQUIRE_HTTPS: "true",
      TRUSTED_PROXY: "127.0.0.1",
      CORS_ORIGINS: `${POS_ORIGIN},${KIOSK_ORIGIN}`,
    },
  });
  server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
  const session = await login("cashier1", "correct-horse-battery-9");
  assert.equal(session.response.status, 200);
  cashierCookie = session.cookie;
  cashierCsrf = session.result.csrfToken;
});

after(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
});

test("staff login issues a limited HTTP-only session and returns no password hash", async () => {
  const response = await send("/api/auth/me", { cookie: cashierCookie });
  const body = await response.json();
  const loginResponse = await send("/api/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: "cashier1", password: "correct-horse-battery-9" }),
  });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(loginResponse.headers.get("cache-control"), "no-store");
  assert.match(loginResponse.headers.get("set-cookie"), /HttpOnly/i);
  assert.match(loginResponse.headers.get("set-cookie"), /SameSite=Lax/i);
  assert.match(loginResponse.headers.get("set-cookie"), /Secure/i);
  assert.match(loginResponse.headers.get("set-cookie"), /Max-Age=28800/i);
  assert.equal(body.staff.role, "CASHIER");
  assert.equal(typeof body.csrfToken, "string");
  assert.equal(JSON.stringify(body).includes("password_hash"), false);
  const storedSessionHash = [...pool.sessions.keys()][0];
  assert.match(storedSessionHash, /^[a-f0-9]{64}$/);
  assert.notEqual(cashierCookie.split("=")[1], storedSessionHash);
});

test("incorrect password is rejected without creating a session", async () => {
  const beforeCount = pool.sessions.size;
  const result = await login("cashier1", "incorrect-password");
  assert.equal(result.response.status, 401);
  assert.equal(result.result.message, "Invalid username or password.");
  assert.equal(pool.sessions.size, beforeCount);
});

test("login limiter enforces a ten-second cooldown and exposes its retry time", async () => {
  const headers = {
    "Content-Type": "application/json",
    "X-Forwarded-For": "198.51.100.27",
  };
  const body = JSON.stringify({ username: "cashier1", password: "incorrect-password" });
  for (let attempt = 0; attempt < 10; attempt += 1) {
    const response = await send("/api/auth/login", { method: "POST", headers, body });
    assert.equal(response.status, 401);
  }

  const limited = await send("/api/auth/login", { method: "POST", headers, body });
  assert.equal(limited.status, 429);
  assert.equal(
    (await limited.json()).message,
    "Too many login attempts. Please try again later.",
  );
  const retryAfter = Number(limited.headers.get("retry-after"));
  assert.ok(retryAfter > 0 && retryAfter <= 10);
  assert.match(limited.headers.get("access-control-expose-headers"), /retry-after/i);

  await new Promise((resolve) => setTimeout(resolve, retryAfter * 1000 + 100));
  const afterCooldown = await send("/api/auth/login", { method: "POST", headers, body });
  assert.equal(afterCooldown.status, 401);
});

test("staff authentication rejects insecure requests and untrusted forwarded headers", async () => {
  const insecure = await send("/api/auth/login", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Forwarded-Proto": "http",
    },
    body: JSON.stringify({ username: "cashier1", password: "correct-horse-battery-9" }),
  });
  assert.equal(insecure.status, 403);
  assert.equal((await insecure.json()).message, "HTTPS is required for staff access.");
});

test("staff order endpoints reject public requests and allow authorized cashier reads", async () => {
  const publicResponse = await send("/api/orders", { origin: KIOSK_ORIGIN });
  assert.equal(publicResponse.status, 401);
  const cashierResponse = await send("/api/orders", { cookie: cashierCookie });
  assert.equal(cashierResponse.status, 200);
});

test("public Kitchen endpoint groups only paid current-day orders and returns an allowlisted shape", async () => {
  const today = pool.kitchenBusinessDate;
  const previousDate = new Date(`${today}T00:00:00.000Z`);
  previousDate.setUTCDate(previousDate.getUTCDate() - 1);
  const yesterday = previousDate.toISOString().slice(0, 10);
  const orderFixture = (overrides = {}) => ({
    id: 501,
    order_number: "A-INTERNAL-ORDER-NUMBER",
    display_order_number: 1,
    display_order_date: today,
    order_type: "DINE_IN",
    order_status: "PENDING",
    payment_status: "PAID",
    created_at: "2026-12-05T02:10:00.000Z",
    customer_name: "Private Customer",
    payment_reference: "PRIVATE-REFERENCE",
    recorded_by_staff_user_id: 27,
    items: [{
      name: "Cheese Pizza",
      variation: "Slice",
      quantity: 2,
      unit_price: "59.00",
    }],
    ...overrides,
  });
  const originalOrders = pool.kitchenOrders;
  pool.kitchenOrders = [
    orderFixture(),
    orderFixture({
      id: 502,
      display_order_number: 2,
      order_status: "PREPARING",
      items: [{ name: "Garlic Bread", variation: "", quantity: 1 }],
    }),
    orderFixture({
      id: 503,
      display_order_number: 3,
      order_status: "READY",
      items: [{ name: "Brownie", variation: "", quantity: 1 }],
    }),
    orderFixture({
      id: 504,
      display_order_number: 4,
      payment_status: "PENDING",
    }),
    orderFixture({
      id: 505,
      display_order_number: 5,
      order_status: "CANCELLED",
    }),
    orderFixture({
      id: 506,
      display_order_date: yesterday,
      display_order_number: 1,
      order_status: "READY",
    }),
  ];

  try {
    const response = await send("/api/kitchen/orders", { origin: KIOSK_ORIGIN });
    const result = await response.json();

    assert.equal(response.status, 200);
    assert.equal(result.status, "success");
    assert.equal(result.business_date, today);
    assert.deepEqual(Object.keys(result.orders).sort(), ["payment", "preparing", "ready"]);
    assert.equal(result.orders.payment.length, 1);
    assert.equal(result.orders.preparing.length, 1);
    assert.equal(result.orders.ready.length, 1);

    const order = result.orders.payment[0];
    assert.equal(order.display_order_number, "001");
    assert.equal(result.orders.preparing[0].display_order_number, "002");
    assert.equal(result.orders.ready[0].display_order_number, "003");
    assert.deepEqual(Object.keys(order).sort(), [
      "created_at",
      "display_order_date",
      "display_order_number",
      "items",
      "order_type",
    ]);
    assert.equal(order.display_order_date, today);
    assert.deepEqual(order.items, [{
      name: "Cheese Pizza",
      variation: "Slice",
      quantity: 2,
    }]);
    assert.deepEqual(Object.keys(order.items[0]).sort(), ["name", "quantity", "variation"]);
    assert.doesNotMatch(
      JSON.stringify(result),
      /A-INTERNAL-ORDER-NUMBER|Private Customer|PRIVATE-REFERENCE|staff_user_id|unit_price/,
    );

    const query = pool.kitchenOrderQueries.at(-1);
    assert.match(query.sql, /CURRENT_TIMESTAMP AT TIME ZONE 'Asia\/Manila'/i);
    assert.match(query.sql, /o\.display_order_date = day\.business_date/i);
    assert.match(query.sql, /UPPER\(BTRIM\(o\.payment_status\)\)\s*=\s*\$1/i);
    assert.match(query.sql, /o\.order_status = ANY\(\$2::varchar\[\]\)/i);
    assert.deepEqual(query.values, ["PAID", ["PENDING", "PREPARING", "READY"]]);
    assert.match(response.headers.get("cache-control"), /no-store/i);
    assert.equal(response.headers.get("pragma"), "no-cache");
    assert.equal(response.headers.get("expires"), "0");

    const publicStaffOrderResponse = await send("/api/orders", { origin: KIOSK_ORIGIN });
    assert.equal(publicStaffOrderResponse.status, 401);
  } finally {
    pool.kitchenOrders = originalOrders;
  }
});

test("Kitchen endpoint returns all three empty arrays without staff authentication", async () => {
  const originalOrders = pool.kitchenOrders;
  pool.kitchenOrders = [];

  try {
    const response = await send("/api/kitchen/orders", { origin: KIOSK_ORIGIN });
    const result = await response.json();

    assert.equal(response.status, 200);
    assert.equal(result.status, "success");
    assert.equal(result.business_date, pool.kitchenBusinessDate);
    assert.deepEqual(result.orders, {
      payment: [],
      preparing: [],
      ready: [],
    });
    assert.equal(response.headers.has("set-cookie"), false);
  } finally {
    pool.kitchenOrders = originalOrders;
  }
});

test("cashier metrics endpoint allows ADMIN and CASHIER and rejects other access", async () => {
  const unauthenticated = await send("/api/cashier/metrics");
  assert.equal(unauthenticated.status, 401);

  const cashierResponse = await send("/api/cashier/metrics", { cookie: cashierCookie });
  assert.equal(cashierResponse.status, 200);

  const admin = await login("admin1", "correct-horse-battery-9");
  const adminResponse = await send("/api/cashier/metrics", { cookie: admin.cookie });
  assert.equal(adminResponse.status, 200);

  const kitchen = {
    id: 3,
    username: "kitchen1",
    display_name: "Test Kitchen",
    password_hash: await bcrypt.hash("correct-horse-battery-9", 4),
    role: "KITCHEN",
    is_active: true,
  };
  pool.users.push(kitchen);
  try {
    const kitchenLogin = await login("kitchen1", "correct-horse-battery-9");
    const kitchenResponse = await send("/api/cashier/metrics", {
      cookie: kitchenLogin.cookie,
    });
    assert.equal(kitchenResponse.status, 403);
  } finally {
    pool.users = pool.users.filter((user) => user.id !== kitchen.id);
  }
});

test("cashier metrics use exact PAID amounts within Manila's half-open business day", async () => {
  const originalMetrics = pool.cashierMetrics;
  pool.cashierMetrics = {
    settled_today: "123456789012345.67",
    business_date: "2026-11-30",
    next_refresh_at: new Date("2026-11-30T16:00:00.000Z"),
  };
  try {
    const response = await send("/api/cashier/metrics", { cookie: cashierCookie });
    const result = await response.json();
    assert.equal(response.status, 200);
    assert.equal(result.settled_today, "123456789012345.67");
    assert.equal(result.business_date, "2026-11-30");
    assert.equal(result.next_refresh_at, "2026-11-30T16:00:00.000Z");

    const query = pool.cashierMetricsQueries.at(-1);
    assert.match(query, /SUM\(payment\.amount\)/i);
    assert.doesNotMatch(query, /SUM\s*\(\s*payment\.amount_received/i);
    assert.match(query, /UPPER\(BTRIM\(payment\.payment_status\)\)\s*=\s*'PAID'/i);
    assert.match(query, /CURRENT_TIMESTAMP AT TIME ZONE 'Asia\/Manila'/i);
    assert.match(query, /business_date::timestamp AT TIME ZONE 'Asia\/Manila'\)\s*AT TIME ZONE 'UTC'/i);
    assert.match(query, /\(business_date \+ 1\)::timestamp AT TIME ZONE 'Asia\/Manila'\)\s*AT TIME ZONE 'UTC'/i);
    assert.match(query, /payment\.paid_at >= bounds\.start_utc/i);
    assert.match(query, /payment\.paid_at < bounds\.end_utc/i);
    assert.doesNotMatch(query, /\bCURRENT_DATE\b/i);
  } finally {
    pool.cashierMetrics = originalMetrics;
  }
});

test("cashier metrics return an exact zero amount when no payments settled", async () => {
  const originalMetrics = pool.cashierMetrics;
  pool.cashierMetrics = {
    settled_today: "0.00",
    business_date: "2026-11-30",
    next_refresh_at: new Date("2026-11-30T16:00:00.000Z"),
  };
  try {
    const response = await send("/api/cashier/metrics", { cookie: cashierCookie });
    const result = await response.json();
    assert.equal(response.status, 200);
    assert.equal(result.settled_today, "0.00");
    assert.match(pool.cashierMetricsQueries.at(-1), /ROUND\(COALESCE\(SUM\(payment\.amount\), 0::numeric\), 2\)::text/i);
  } finally {
    pool.cashierMetrics = originalMetrics;
  }
});

test("existing order detail is available to CASHIER and ADMIN only", async () => {
  const orderNumber = "A-EXISTING-ORDER";
  const createdAt = new Date().toISOString();
  pool.orders.push({
    id: 1000,
    order_number: orderNumber,
    order_type: "DINE_IN",
    order_status: "PENDING",
    payment_status: "PENDING",
    payment_method: "CASH",
    subtotal: "59.00",
    total_amount: "59.00",
    created_at: createdAt,
    updated_at: createdAt,
  });
  pool.items.push({
    id: 1000,
    order_id: 1000,
    product_id: 1,
    product_name: "Cheese Pizza",
    variation: "Slice",
    quantity: 1,
    unit_price: "59.00",
    subtotal: "59.00",
  });
  const kitchen = {
    id: 3,
    username: "kitchen1",
    display_name: "Test Kitchen",
    password_hash: await bcrypt.hash("correct-horse-battery-9", 4),
    role: "KITCHEN",
    is_active: true,
  };
  pool.users.push(kitchen);

  try {
    const cashierResponse = await send(`/api/orders/${orderNumber}`, { cookie: cashierCookie });
    const cashierResult = await cashierResponse.json();
    assert.equal(cashierResponse.status, 200);
    assert.equal(cashierResult.order.order_number, orderNumber);
    assert.equal(cashierResult.order.items.length, 1);

    const admin = await login("admin1", "correct-horse-battery-9");
    adminCookie = admin.cookie;
    adminCsrf = admin.result.csrfToken;
    const adminResponse = await send(`/api/orders/${orderNumber}`, { cookie: admin.cookie });
    const adminResult = await adminResponse.json();
    assert.equal(adminResponse.status, 200);
    assert.equal(adminResult.order.order_number, orderNumber);

    const unauthenticatedResponse = await send(`/api/orders/${orderNumber}`);
    assert.equal(unauthenticatedResponse.status, 401);

    const kitchenLogin = await login("kitchen1", "correct-horse-battery-9");
    const kitchenResponse = await send(`/api/orders/${orderNumber}`, { cookie: kitchenLogin.cookie });
    assert.equal(kitchenResponse.status, 403);
  } finally {
    pool.orders = pool.orders.filter((order) => order.id !== 1000);
    pool.items = pool.items.filter((item) => item.order_id !== 1000);
    pool.users = pool.users.filter((user) => user.id !== kitchen.id);
  }
});

test("cashier payment recording is transactional, attributed, and idempotent", async () => {
  const order = addPendingOrder(1100, "A-PAYMENT-CASH");
  const path = `/api/orders/${order.order_number}/payments`;
  const key = crypto.randomUUID();
  const record = (body, idempotencyKey = key, options = {}) => send(path, {
    method: "POST",
    cookie: cashierCookie,
    csrf: cashierCsrf,
    headers: {
      "Content-Type": "application/json",
      "Idempotency-Key": idempotencyKey,
    },
    body: JSON.stringify(body),
    ...options,
  });
  const queryStart = pool.paymentQueries.length;
  const kitchen = {
    id: 4,
    username: "kitchen2",
    display_name: "Test Kitchen",
    password_hash: await bcrypt.hash("correct-horse-battery-9", 4),
    role: "KITCHEN",
    is_active: true,
  };
  pool.users.push(kitchen);

  try {
    const unauthenticated = await send(path, {
      method: "POST",
      headers: { "Content-Type": "application/json", "Idempotency-Key": key },
      body: JSON.stringify({ payment_method: "CASH", amount_received: "70.00" }),
    });
    assert.equal(unauthenticated.status, 401);

    const missingCsrf = await send(path, {
      method: "POST",
      cookie: cashierCookie,
      headers: { "Content-Type": "application/json", "Idempotency-Key": key },
      body: JSON.stringify({ payment_method: "CASH", amount_received: "70.00" }),
    });
    assert.equal(missingCsrf.status, 403);

    const kitchenLogin = await login("kitchen2", "correct-horse-battery-9");
    const kitchenResponse = await send(path, {
      method: "POST",
      cookie: kitchenLogin.cookie,
      csrf: kitchenLogin.result.csrfToken,
      headers: { "Content-Type": "application/json", "Idempotency-Key": key },
      body: JSON.stringify({ payment_method: "CASH", amount_received: "70.00" }),
    });
    assert.equal(kitchenResponse.status, 403);

    const invalidKey = await record({ payment_method: "CASH", amount_received: "70.00" }, "not-a-uuid");
    assert.equal(invalidKey.status, 400);

    const unsupportedField = await record({
      payment_method: "CASH",
      amount_received: "70.00",
      recorded_by_staff_user_id: 999,
    });
    assert.equal(unsupportedField.status, 400);

    const insufficient = await record({ payment_method: "CASH", amount_received: "58.99" });
    assert.equal(insufficient.status, 422);

    const firstResponse = await record({ payment_method: "CASH", amount_received: "70.00" });
    const first = await firstResponse.json();
    assert.equal(firstResponse.status, 201);
    assert.equal(first.payment.payment_status, "PAID");
    assert.equal(first.payment.payment_method, "CASH");
    assert.equal(first.payment.amount, "59.00");
    assert.equal(first.payment.amount_received, "70.00");
    assert.equal(first.payment.change_amount, "11.00");
    assert.equal(first.payment.recorded_by_staff_user_id, 1);
    assert.equal(first.order.payment_status, "PAID");
    assert.equal(first.order.payment_method, "CASH");
    assert.equal(first.order.order_status, "PENDING");
    assert.equal(first.order.payment_history.length, 1);

    const replayResponse = await record({ payment_method: "cash", amount_received: "070.0" });
    const replay = await replayResponse.json();
    assert.equal(replayResponse.status, 200);
    assert.equal(replay.payment.id, first.payment.id);
    assert.equal(replay.order.order_number, first.order.order_number);

    const conflictResponse = await record({ payment_method: "CASH", amount_received: "71.00" });
    const conflict = await conflictResponse.json();
    assert.equal(conflictResponse.status, 409);
    assert.equal(conflict.code, "IDEMPOTENCY_KEY_REUSED");
    const alreadyPaidResponse = await record(
      { payment_method: "CASH", amount_received: "70.00" },
      crypto.randomUUID(),
    );
    const alreadyPaid = await alreadyPaidResponse.json();
    assert.equal(alreadyPaidResponse.status, 409);
    assert.equal(alreadyPaid.code, "ORDER_ALREADY_PAID");
    assert.equal(pool.payments.filter((payment) => payment.order_id === order.id).length, 1);

    const detailResponse = await send(`/api/orders/${order.order_number}`, { cookie: cashierCookie });
    const detail = await detailResponse.json();
    assert.equal(detailResponse.status, 200);
    assert.equal(detail.order.payment_history.length, 1);
    assert.equal(detail.order.payment_history[0].payment_method, "CASH");
    assert.match(pool.paymentQueries.slice(queryStart).join("\n"), /FOR UPDATE/);
    assert.match(
      pool.paymentQueries.slice(queryStart).join("\n"),
      /ON CONFLICT \(idempotency_key\) WHERE idempotency_key IS NOT NULL DO NOTHING/,
    );
  } finally {
    pool.orders = pool.orders.filter((candidate) => candidate.id !== order.id);
    pool.payments = pool.payments.filter((payment) => payment.order_id !== order.id);
    pool.users = pool.users.filter((user) => user.id !== kitchen.id);
  }
});

test("ADMIN can record a payment with the authenticated staff attribution", async () => {
  const order = addPendingOrder(1103, "A-PAYMENT-ADMIN");
  const admin = await login("admin1", "correct-horse-battery-9");
  try {
    const response = await send(`/api/orders/${order.order_number}/payments`, {
      method: "POST",
      cookie: admin.cookie,
      csrf: admin.result.csrfToken,
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": crypto.randomUUID(),
      },
      body: JSON.stringify({ payment_method: "CASH", amount_received: "59.00" }),
    });
    const result = await response.json();
    assert.equal(response.status, 201);
    assert.equal(result.payment.recorded_by_staff_user_id, 2);
  } finally {
    pool.orders = pool.orders.filter((candidate) => candidate.id !== order.id);
    pool.payments = pool.payments.filter((payment) => payment.order_id !== order.id);
  }
});

test("GCash payments require manual verification and reject duplicate normalized references", async () => {
  const firstOrder = addPendingOrder(1101, "A-PAYMENT-GCASH-1");
  const secondOrder = addPendingOrder(1102, "A-PAYMENT-GCASH-2");
  const request = (order, key, body) => send(`/api/orders/${order.order_number}/payments`, {
    method: "POST",
    cookie: cashierCookie,
    csrf: cashierCsrf,
    headers: {
      "Content-Type": "application/json",
      "Idempotency-Key": key,
    },
    body: JSON.stringify(body),
  });

  try {
    const missingVerification = await request(firstOrder, crypto.randomUUID(), {
      payment_method: "GCASH",
      reference_number: "Ref-123",
    });
    assert.equal(missingVerification.status, 400);

    const firstResponse = await request(firstOrder, crypto.randomUUID(), {
      payment_method: "GCASH",
      reference_number: " Ref-123 ",
      gcash_manually_verified: true,
    });
    const first = await firstResponse.json();
    assert.equal(firstResponse.status, 201);
    assert.equal(first.payment.amount_received, "59.00");
    assert.equal(first.payment.change_amount, "0.00");
    assert.equal(first.payment.reference_number, "Ref-123");

    const duplicateResponse = await request(secondOrder, crypto.randomUUID(), {
      payment_method: "GCASH",
      reference_number: "ref-123",
      gcash_manually_verified: true,
    });
    const duplicate = await duplicateResponse.json();
    assert.equal(duplicateResponse.status, 409);
    assert.equal(duplicate.code, "GCASH_REFERENCE_ALREADY_USED");
    assert.equal(secondOrder.payment_status, "PENDING");
  } finally {
    pool.orders = pool.orders.filter(
      (candidate) => candidate.id !== firstOrder.id && candidate.id !== secondOrder.id,
    );
    pool.payments = pool.payments.filter(
      (payment) => payment.order_id !== firstOrder.id && payment.order_id !== secondOrder.id,
    );
  }
});

test("cashier cannot access admin-only staff directory", async () => {
  const response = await send("/api/admin/staff", { cookie: cashierCookie });
  assert.equal(response.status, 403);
  const publicResponse = await send("/api/admin/staff", { origin: KIOSK_ORIGIN });
  assert.equal(publicResponse.status, 401);
});

test("admin can access staff directory without receiving hashes", async () => {
  const admin = await login("admin1", "correct-horse-battery-9");
  const response = await send("/api/admin/staff", { cookie: admin.cookie });
  const result = await response.json();
  assert.equal(response.status, 200);
  assert.equal(result.staff.length, 2);
  assert.equal(JSON.stringify(result).includes("password_hash"), false);
});

test("admin cannot demote their own account", async () => {
  const admin = await login("admin1", "correct-horse-battery-9");
  const updatesBefore = pool.staffUpdates.length;
  const response = await send("/api/admin/staff/2", {
    method: "PATCH",
    cookie: admin.cookie,
    csrf: admin.result.csrfToken,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ role: "CASHIER" }),
  });
  const result = await response.json();

  assert.equal(response.status, 409);
  assert.match(result.message, /cannot change your own role/);
  assert.equal(pool.users.find((user) => user.id === 2).role, "ADMIN");
  assert.equal(pool.staffUpdates.length, updatesBefore);
});

test("admin cannot deactivate their own account", async () => {
  const admin = await login("admin1", "correct-horse-battery-9");
  const updatesBefore = pool.staffUpdates.length;
  const response = await send("/api/admin/staff/2", {
    method: "PATCH",
    cookie: admin.cookie,
    csrf: admin.result.csrfToken,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ is_active: false }),
  });
  const result = await response.json();

  assert.equal(response.status, 409);
  assert.match(result.message, /cannot change your own role or deactivate/);
  assert.equal(pool.users.find((user) => user.id === 2).is_active, true);
  assert.equal(pool.staffUpdates.length, updatesBefore);
});

test("expired sessions are rejected", async () => {
  const token = crypto.randomBytes(32).toString("base64url");
  const expiredTokenHash = crypto.createHash("sha256").update(token).digest("hex");
  pool.sessions.set(expiredTokenHash, {
    staff_user_id: 1,
    expires_at: Date.now() - 1000,
    revoked_at: null,
  });
  const response = await send("/api/auth/me", {
    cookie: `dmf_staff_session=${token}`,
  });
  assert.equal(response.status, 401);
});

test("customer product browsing and public order creation remain compatible and idempotent", async () => {
  const productsResponse = await send("/api/products", { origin: KIOSK_ORIGIN });
  const products = await productsResponse.json();
  assert.equal(productsResponse.status, 200);
  assert.equal(products.products.length, 1);

  const idempotencyKey = crypto.randomUUID();
  const payload = {
    order_type: "DINE_IN",
    payment_method: "CASH",
    items: [{ product_id: 1, quantity: 2 }],
  };
  const create = () => send("/api/orders", {
    origin: KIOSK_ORIGIN,
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Idempotency-Key": idempotencyKey,
    },
    body: JSON.stringify(payload),
  });
  const firstResponse = await create();
  const first = await firstResponse.json();
  const replayResponse = await create();
  const replay = await replayResponse.json();
  const conflictResponse = await send("/api/orders", {
    origin: KIOSK_ORIGIN,
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Idempotency-Key": idempotencyKey,
    },
    body: JSON.stringify({
      ...payload,
      items: [{ product_id: 1, quantity: 1 }],
    }),
  });
  const conflict = await conflictResponse.json();
  assert.equal(firstResponse.status, 201);
  assert.equal(replayResponse.status, 200);
  assert.equal(conflictResponse.status, 409);
  assert.equal(conflict.code, "IDEMPOTENCY_KEY_REUSED");
  assert.equal(first.status, "success");
  assert.equal(first.order.payment_status, "PENDING");
  assert.equal(Object.hasOwn(first.order, "payment_history"), false);
  assert.equal(first.order.order_number, replay.order.order_number);
  assert.equal(first.order.items[0].subtotal, "118.00");
  assert.equal(pool.orders.length, 1);
  assert.equal(pool.idempotency.size, 1);
  assert.equal(pool.orders[0].created_by_staff_user_id, null);
});

test("cashier order creation requires authentication and saves pending attributed orders", async () => {
  const idempotencyKey = crypto.randomUUID();
  const payload = {
    order_type: "DINE_IN",
    payment_method: "CASH",
    items: [{ product_id: 1, quantity: 1 }],
  };
  const create = (options = {}) => send("/api/cashier/orders", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Idempotency-Key": idempotencyKey,
    },
    body: JSON.stringify(payload),
    ...options,
  });

  const unauthenticated = await create();
  assert.equal(unauthenticated.status, 401);

  let createdOrder;
  try {
    const response = await create({ cookie: cashierCookie, csrf: cashierCsrf });
    const result = await response.json();
    assert.equal(response.status, 201);
    assert.equal(result.status, "success");
    assert.equal(result.order.payment_status, "PENDING");
    assert.equal(result.order.order_status, "PENDING");

    createdOrder = pool.orders.find((order) => order.order_number === result.order.order_number);
    assert.ok(createdOrder);
    assert.equal(createdOrder.created_by_staff_user_id, 1);
    assert.equal(createdOrder.payment_status, "PENDING");
    assert.equal(createdOrder.order_status, "PENDING");
    assert.equal(pool.payments.some((payment) => payment.order_id === createdOrder.id), false);
  } finally {
    if (createdOrder) {
      pool.orders = pool.orders.filter((order) => order.id !== createdOrder.id);
      pool.items = pool.items.filter((item) => item.order_id !== createdOrder.id);
    }
    pool.idempotency.delete(idempotencyKey);
  }
});

test("Cashier order creation requires a trusted origin and CSRF token", async () => {
  const ordersBefore = pool.orders.length;
  const payload = {
    order_type: "DINE_IN",
    payment_method: "CASH",
    items: [{ product_id: 1, quantity: 1 }],
  };
  const request = (origin, csrf) => send("/api/cashier/orders", {
    origin,
    method: "POST",
    cookie: cashierCookie,
    csrf,
    headers: {
      "Content-Type": "application/json",
      "Idempotency-Key": crypto.randomUUID(),
    },
    body: JSON.stringify(payload),
  });

  const untrustedOrigin = await request("https://untrusted.test", cashierCsrf);
  const missingCsrf = await request(POS_ORIGIN, null);

  assert.equal(untrustedOrigin.status, 403);
  assert.equal(missingCsrf.status, 403);
  assert.equal(pool.orders.length, ordersBefore);
});

test("ADMIN can create an attributed order through the Cashier endpoint", async () => {
  const idempotencyKey = crypto.randomUUID();
  let createdOrder;

  try {
    const response = await send("/api/cashier/orders", {
      method: "POST",
      cookie: adminCookie,
      csrf: adminCsrf,
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": idempotencyKey,
      },
      body: JSON.stringify({
        order_type: "TAKE_OUT",
        payment_method: "GCASH",
        items: [{ product_id: 1, quantity: 1 }],
      }),
    });
    const result = await response.json();
    assert.equal(response.status, 201);
    createdOrder = pool.orders.find((order) => order.order_number === result.order.order_number);
    assert.ok(createdOrder);
    assert.equal(createdOrder.created_by_staff_user_id, 2);
  } finally {
    if (createdOrder) {
      pool.orders = pool.orders.filter((order) => order.id !== createdOrder.id);
      pool.items = pool.items.filter((item) => item.order_id !== createdOrder.id);
    }
    pool.idempotency.delete(idempotencyKey);
  }
});

test("Cashier orders support idempotent replay and reject conflicting reuse", async () => {
  const idempotencyKey = crypto.randomUUID();
  const payload = {
    order_type: "DINE_IN",
    payment_method: "CASH",
    items: [{ product_id: 1, quantity: 1 }],
  };
  const create = (body, cookie = cashierCookie, csrf = cashierCsrf) =>
    send("/api/cashier/orders", {
      method: "POST",
      cookie,
      csrf,
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": idempotencyKey,
      },
      body: JSON.stringify(body),
    });
  let createdOrder;

  try {
    const firstResponse = await create(payload);
    const first = await firstResponse.json();
    const replayResponse = await create(payload);
    const replay = await replayResponse.json();
    const conflictResponse = await create({
      ...payload,
      items: [{ product_id: 1, quantity: 2 }],
    });
    const conflict = await conflictResponse.json();
    const otherStaffResponse = await create(payload, adminCookie, adminCsrf);

    assert.equal(firstResponse.status, 201);
    assert.equal(replayResponse.status, 200);
    assert.equal(replay.order.order_number, first.order.order_number);
    assert.equal(conflictResponse.status, 409);
    assert.equal(conflict.code, "IDEMPOTENCY_KEY_REUSED");
    assert.equal(otherStaffResponse.status, 409);
    assert.equal(pool.idempotency.get(idempotencyKey).request_hash.length, 64);
    createdOrder = pool.orders.find((order) => order.order_number === first.order.order_number);
    assert.ok(createdOrder);
    assert.equal(createdOrder.created_by_staff_user_id, 1);
  } finally {
    if (createdOrder) {
      pool.orders = pool.orders.filter((order) => order.id !== createdOrder.id);
      pool.items = pool.items.filter((item) => item.order_id !== createdOrder.id);
    }
    pool.idempotency.delete(idempotencyKey);
  }
});

test("logout revokes the staff session and invalidates subsequent requests", async () => {
  const missingCsrf = await send("/api/auth/logout", {
    method: "POST",
    cookie: cashierCookie,
  });
  assert.equal(missingCsrf.status, 403);
  const logout = await send("/api/auth/logout", {
    method: "POST",
    cookie: cashierCookie,
    csrf: cashierCsrf,
  });
  assert.equal(logout.status, 200);
  assert.match(logout.headers.get("set-cookie"), /Max-Age=0/);
  const current = await send("/api/auth/me", { cookie: cashierCookie });
  assert.equal(current.status, 401);
});

test("CORS preflight permits credentials and the kiosk idempotency header for configured origins", async () => {
  const response = await send("/api/orders", {
    origin: KIOSK_ORIGIN,
    method: "OPTIONS",
    headers: {
      "Access-Control-Request-Method": "POST",
      "Access-Control-Request-Headers": "content-type,idempotency-key",
    },
  });
  assert.equal(response.status, 204);
  assert.equal(response.headers.get("access-control-allow-credentials"), "true");
  assert.match(response.headers.get("access-control-allow-headers"), /Idempotency-Key/i);
});
