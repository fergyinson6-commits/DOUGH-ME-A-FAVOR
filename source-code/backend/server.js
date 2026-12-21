require("dotenv").config({
  path: process.env.DOTENV_CONFIG_PATH || ".env",
  override: process.env.DOTENV_CONFIG_OVERRIDE === "true",
});

const express = require("express");
const cors = require("cors");
const crypto = require("crypto");
const net = require("net");
const defaultPool = require("./db");
const { createAuth, isValidOrigin } = require("./auth");
const { createErpNextClient } = require("./erpnext/client");
const { createErpNextService } = require("./erpnext/service");
const { createErpNextExportWorker } = require("./erpnext/export-worker");

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || "127.0.0.1";

const ORDER_TYPES = new Set(["DINE_IN", "TAKE_OUT"]);
const PAYMENT_METHODS = new Map([
  ["CASH", "CASH"],
  ["GCASH", "GCASH"],
]);
const KDS_STATUS_TRANSITIONS = Object.freeze({
  PENDING: "PREPARING",
  PREPARING: "READY",
});
const DEFAULT_KDS_WRITE_ORIGINS = Object.freeze([
  "http://127.0.0.1:4179",
  "http://127.0.0.1:5500",
]);
const FORWARDED_REQUEST_HEADERS = Object.freeze([
  "Forwarded",
  "X-Forwarded-For",
  "X-Forwarded-Host",
  "X-Forwarded-Port",
  "X-Forwarded-Proto",
]);

function isLoopbackAddress(address) {
  if (typeof address !== "string") return false;
  const normalized = address.toLowerCase().replace(/^::ffff:/, "");
  return normalized === "::1"
    || (net.isIPv4(normalized) && normalized.startsWith("127."));
}

function hostUsesGatewayPort(hostHeader) {
  if (typeof hostHeader !== "string") return false;
  return hostHeader.split(",").some((host) => {
    try {
      return new URL(`http://${host.trim()}`).port === "8443";
    } catch {
      return false;
    }
  });
}

function getKdsWriteOrigins(env) {
  const configuredOrigins = env.KDS_WRITE_ORIGINS === undefined
    ? DEFAULT_KDS_WRITE_ORIGINS
    : env.KDS_WRITE_ORIGINS.split(",").map((origin) => origin.trim()).filter(Boolean);
  if (configuredOrigins.length === 0) {
    throw new Error("KDS_WRITE_ORIGINS must contain at least one local origin.");
  }

  const origins = new Set();
  for (const origin of configuredOrigins) {
    let parsed;
    try {
      parsed = new URL(origin);
    } catch {
      throw new Error("KDS_WRITE_ORIGINS must contain exact loopback origins.");
    }
    const hostname = parsed.hostname.replace(/^\[|\]$/g, "");
    if (
      !["http:", "https:"].includes(parsed.protocol)
      || parsed.origin !== origin
      || !isLoopbackAddress(hostname)
      || parsed.port === "8443"
    ) {
      throw new Error("KDS_WRITE_ORIGINS must contain exact loopback origins, excluding port 8443.");
    }
    origins.add(origin);
  }
  return origins;
}

function createKdsLocalRequestGuard(allowedOrigins) {
  return (req, res, next) => {
    if (
      !isLoopbackAddress(req.socket?.remoteAddress)
      || FORWARDED_REQUEST_HEADERS.some((header) => req.get(header))
      || hostUsesGatewayPort(req.get("Host"))
    ) {
      return res.status(403).json({
        status: "error",
        code: "KDS_LOCAL_CONNECTION_REQUIRED",
        message: "Kitchen status updates are available only from a direct local connection.",
      });
    }
    if (!allowedOrigins.has(req.get("Origin"))) {
      return res.status(403).json({
        status: "error",
        code: "KDS_ORIGIN_NOT_ALLOWED",
        message: "Kitchen status updates are not allowed from this origin.",
      });
    }
    return next();
  };
}

function createKdsKongRequestGuard(proxyAddress) {
  const expectedAddress = proxyAddress.toLowerCase().replace(/^::ffff:/, "");
  return (req, res, next) => {
    const remoteAddress = typeof req.socket?.remoteAddress === "string"
      ? req.socket.remoteAddress.toLowerCase().replace(/^::ffff:/, "")
      : "";
    if (remoteAddress !== expectedAddress) {
      return res.status(403).json({
        status: "error",
        code: "KDS_KONG_CONNECTION_REQUIRED",
        message: "Kitchen status updates are available only through the configured gateway.",
      });
    }
    return next();
  };
}

function isValidKitchenOrderDate(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

class RequestError extends Error {
  constructor(status, message, code) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function parseQuantity(value) {
  if (!Number.isInteger(value) || value <= 0) {
    throw new RequestError(400, "Each item quantity must be a positive integer.");
  }
  return value;
}

function toCents(value, label) {
  const text = String(value);
  const match = text.match(/^(\d+)(?:\.(\d{1,2}))?$/);
  if (!match) {
    throw new Error(`Invalid monetary value returned for ${label}.`);
  }
  return BigInt(match[1]) * 100n + BigInt((match[2] || "").padEnd(2, "0"));
}

function fromCents(cents) {
  return `${cents / 100n}.${String(cents % 100n).padStart(2, "0")}`;
}

function normalizeProductItem(product, quantity, selectedPizzaNames = []) {
  const isPizza = product.category === "Pizza";
  const pizzaMatch = isPizza && product.name.match(/^(.*?)\s+\((Slice|Whole)\)$/);
  if (isPizza && !pizzaMatch) {
    throw new RequestError(422, `Pizza variation is not configured for product ${product.id}.`);
  }

  const isBarkadaCombo =
    product.category === "Combos" && /^Barkada Combo(?:\s|$)/i.test(product.name);
  const variation = isBarkadaCombo
    ? `Pizzas: ${selectedPizzaNames.join(" + ")}`
    : (pizzaMatch ? pizzaMatch[2] : "");
  const productName = pizzaMatch ? pizzaMatch[1] : product.name;
  const unitCents = toCents(product.price, `product ${product.id}`);
  const subtotalCents = unitCents * BigInt(quantity);

  return {
    productId: product.id,
    name: productName,
    variation,
    quantity,
    unitCents,
    subtotalCents,
  };
}

async function getOrderItems(client, orderIds) {
  if (orderIds.length === 0) return new Map();
  const result = await client.query(
    `SELECT id, order_id, product_id, product_name, variation, quantity, unit_price, subtotal
     FROM order_items
     WHERE order_id = ANY($1)
     ORDER BY id ASC`,
    [orderIds],
  );
  const itemsByOrder = new Map();
  result.rows.forEach((item) => {
    const items = itemsByOrder.get(item.order_id) || [];
    items.push({
      id: item.id,
      product_id: item.product_id,
      name: item.product_name,
      product_name: item.product_name,
      variation: item.variation || "",
      quantity: item.quantity,
      unitPrice: item.unit_price,
      unit_price: item.unit_price,
      subtotal: item.subtotal,
    });
    itemsByOrder.set(item.order_id, items);
  });
  return itemsByOrder;
}

function serializeOrder(order, items) {
  return {
    id: order.id,
    order_number: order.order_number,
    display_order_number: order.display_order_number == null
      ? null
      : String(order.display_order_number).padStart(3, "0"),
    display_order_date: order.display_order_date,
    order_type: order.order_type,
    order_status: order.order_status,
    payment_status: order.payment_status,
    payment_method: order.payment_method,
    subtotal: order.subtotal,
    total: order.total_amount,
    total_amount: order.total_amount,
    created_at: order.created_at,
    updated_at: order.updated_at,
    items,
  };
}

function serializeKitchenOrder(order) {
  return {
    display_order_number: String(order.display_order_number).padStart(3, "0"),
    display_order_date: order.display_order_date,
    order_type: order.order_type,
    created_at: order.created_at,
    items: order.items.map((item) => ({
      name: item.name,
      variation: item.variation,
      quantity: item.quantity,
    })),
  };
}

function getIdempotencyKey(req) {
  const key = req.get("Idempotency-Key");
  if (
    typeof key !== "string"
    || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(key)
  ) {
    throw new RequestError(400, "A valid UUID v4 Idempotency-Key header is required.");
  }
  return key.toLowerCase();
}

function normalizeOrderRequest(orderType, paymentMethod, items) {
  return {
    order_type: orderType,
    payment_method: PAYMENT_METHODS.get(paymentMethod.toUpperCase()),
    items: items.map((item, index) => {
      if (!item || !Number.isSafeInteger(item.product_id) || item.product_id <= 0) {
        throw new RequestError(400, `Item ${index + 1} must include a valid product_id.`);
      }
      const normalized = {
        product_id: item.product_id,
        quantity: parseQuantity(item.quantity),
      };
      if (item.selected_pizza_ids !== undefined) {
        if (
          !Array.isArray(item.selected_pizza_ids)
          || item.selected_pizza_ids.length !== 2
          || item.selected_pizza_ids.some((id) => !Number.isSafeInteger(id) || id <= 0)
        ) {
          throw new RequestError(400, "selected_pizza_ids must contain exactly two valid product IDs.");
        }
        normalized.selected_pizza_ids = item.selected_pizza_ids;
      }
      return normalized;
    }),
  };
}

function hashOrderRequest(normalizedRequest, staffUserId = null) {
  const requestToHash = staffUserId === null
    ? normalizedRequest
    : { ...normalizedRequest, staff_user_id: staffUserId };
  return crypto.createHash("sha256").update(JSON.stringify(requestToHash)).digest("hex");
}

function normalizePaymentRequest(orderNumber, body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new RequestError(400, "A payment request body is required.", "INVALID_PAYMENT_REQUEST");
  }
  if (typeof body.payment_method !== "string") {
    throw new RequestError(400, "payment_method must be CASH or GCASH.", "INVALID_PAYMENT_METHOD");
  }
  const paymentMethod = body.payment_method.toUpperCase();
  if (!PAYMENT_METHODS.has(paymentMethod)) {
    throw new RequestError(400, "payment_method must be CASH or GCASH.", "INVALID_PAYMENT_METHOD");
  }

  const allowedFields = paymentMethod === "CASH"
    ? new Set(["payment_method", "amount_received"])
    : new Set(["payment_method", "reference_number", "gcash_manually_verified"]);
  if (Object.keys(body).some((field) => !allowedFields.has(field))) {
    throw new RequestError(400, "The payment request contains unsupported fields.", "INVALID_PAYMENT_REQUEST");
  }

  const normalized = {
    order_number: String(orderNumber || "").trim().toUpperCase(),
    payment_method: paymentMethod,
  };
  if (!normalized.order_number) {
    throw new RequestError(400, "A valid order number is required.", "INVALID_ORDER_NUMBER");
  }

  if (paymentMethod === "CASH") {
    if (
      typeof body.amount_received !== "string"
      || body.amount_received.length > 32
      || !/^\d+(?:\.\d{1,2})?$/.test(body.amount_received)
    ) {
      throw new RequestError(
        400,
        "amount_received must be a non-negative amount with up to two decimal places.",
        "INVALID_AMOUNT_RECEIVED",
      );
    }
    const amountReceivedCents = toCents(body.amount_received, "amount_received");
    if (amountReceivedCents > 999999999999n) {
      throw new RequestError(400, "amount_received exceeds the supported amount.", "INVALID_AMOUNT_RECEIVED");
    }
    normalized.amount_received = fromCents(amountReceivedCents);
    return { ...normalized, amountReceivedCents };
  }

  if (body.gcash_manually_verified !== true) {
    throw new RequestError(
      400,
      "GCash receipt must be manually verified by the signed-in staff member.",
      "GCASH_VERIFICATION_REQUIRED",
    );
  }
  if (typeof body.reference_number !== "string") {
    throw new RequestError(400, "A GCash reference number is required.", "INVALID_GCASH_REFERENCE");
  }
  const referenceNumber = body.reference_number.trim();
  if (!referenceNumber || [...referenceNumber].length > 100) {
    throw new RequestError(
      400,
      "The GCash reference number must contain 1 to 100 characters.",
      "INVALID_GCASH_REFERENCE",
    );
  }
  normalized.reference_number = referenceNumber.toLowerCase();
  normalized.gcash_manually_verified = true;
  return {
    ...normalized,
    referenceNumber,
  };
}

function hashPaymentRequest(normalizedRequest) {
  const request = {
    order_number: normalizedRequest.order_number,
    payment_method: normalizedRequest.payment_method,
  };
  if (normalizedRequest.payment_method === "CASH") {
    request.amount_received = normalizedRequest.amount_received;
  } else {
    request.reference_number = normalizedRequest.reference_number;
    request.gcash_manually_verified = true;
  }
  return crypto.createHash("sha256").update(JSON.stringify(request)).digest("hex");
}

function serializePayment(payment) {
  return {
    id: payment.id,
    order_id: payment.order_id,
    payment_method: payment.payment_method,
    amount: payment.amount,
    payment_status: payment.payment_status,
    reference_number: payment.reference_number,
    paid_at: payment.paid_at,
    created_at: payment.created_at,
    amount_received: payment.amount_received,
    change_amount: payment.change_amount,
    recorded_by_staff_user_id: payment.recorded_by_staff_user_id,
  };
}


async function getOrderRecordById(client, orderId) {
  const result = await client.query(
    `SELECT id, order_number,
            display_order_date, display_order_number,
            order_type, order_status, payment_status,
            payment_method, subtotal, total_amount,
            created_at AT TIME ZONE 'UTC' AS created_at,
            updated_at AT TIME ZONE 'UTC' AS updated_at
     FROM public.orders
     WHERE id = $1`,
    [orderId],
  );
  return result.rows[0] || null;
}

async function getPaymentHistory(client, orderId) {
  const result = await client.query(
    `SELECT id, order_id, payment_method, amount, payment_status,
            reference_number,
            paid_at AT TIME ZONE 'UTC' AS paid_at,
            created_at AT TIME ZONE 'UTC' AS created_at,
            amount_received, change_amount, recorded_by_staff_user_id
     FROM public.payments
     WHERE order_id = $1
     ORDER BY created_at DESC, id DESC`,
    [orderId],
  );
  return result.rows.map(serializePayment);
}

async function serializeOrderWithItems(client, order) {
  const itemsByOrder = await getOrderItems(client, [order.id]);
  return serializeOrder(order, itemsByOrder.get(order.id) || []);
}

async function serializeOrderWithPaymentHistory(client, order) {
  return {
    ...await serializeOrderWithItems(client, order),
    payment_history: await getPaymentHistory(client, order.id),
  };
}

async function findPaymentReplay(client, idempotencyKey, requestHash) {
  const result = await client.query(
    `SELECT id, order_id, request_hash, payment_method, amount, payment_status,
            reference_number,
            paid_at AT TIME ZONE 'UTC' AS paid_at,
            created_at AT TIME ZONE 'UTC' AS created_at,
            amount_received, change_amount, recorded_by_staff_user_id
     FROM public.payments
     WHERE idempotency_key = $1
     FOR UPDATE`,
    [idempotencyKey],
  );
  if (result.rows.length === 0) return null;
  const payment = result.rows[0];
  if (payment.request_hash !== requestHash) return { conflict: true };

  const order = await getOrderRecordById(client, payment.order_id);
  if (!order) throw new Error("The payment idempotency record has no associated order.");
  return {
    conflict: false,
    payment: serializePayment(payment),
    order: await serializeOrderWithItems(client, order),
  };
}


async function getOrderForIdempotencyKey(client, idempotencyKey) {
  const result = await client.query(
    `SELECT o.id, o.order_number,
            o.display_order_date, o.display_order_number,
            o.order_type, o.order_status, o.payment_status,
            o.payment_method, o.subtotal, o.total_amount,
            o.created_at AT TIME ZONE 'UTC' AS created_at,
            o.updated_at AT TIME ZONE 'UTC' AS updated_at
     FROM public.order_idempotency_keys AS k
     JOIN public.orders AS o ON o.id = k.order_id
     WHERE k.idempotency_key = $1`,
    [idempotencyKey],
  );
  if (result.rows.length !== 1) {
    throw new Error("The idempotency record does not reference a saved order.");
  }
  const order = result.rows[0];
  const itemsByOrder = await getOrderItems(client, [order.id]);
  return serializeOrder(order, itemsByOrder.get(order.id) || []);
}

async function findIdempotentReplay(client, idempotencyKey, requestHash) {
  const result = await client.query(
    `SELECT request_hash
     FROM public.order_idempotency_keys
     WHERE idempotency_key = $1
     FOR UPDATE`,
    [idempotencyKey],
  );
  if (result.rows.length === 0) return null;
  if (result.rows[0].request_hash !== requestHash) {
    return { conflict: true };
  }
  return {
    conflict: false,
    order: await getOrderForIdempotencyKey(client, idempotencyKey),
  };
}

function createApp({ pool = defaultPool, env = process.env, erpNextClient } = {}) {
  if (env.NODE_ENV === "production" && !env.CORS_ORIGINS) {
    throw new Error("CORS_ORIGINS must be configured before starting in production.");
  }
  if (
    env.ERPNEXT_POS_INVOICE_EXPORT_ENABLED !== undefined
    && !["true", "false"].includes(env.ERPNEXT_POS_INVOICE_EXPORT_ENABLED)
  ) {
    throw new Error("ERPNEXT_POS_INVOICE_EXPORT_ENABLED must be set to true or false.");
  }
  if (
    env.ERPNEXT_POS_INVOICE_EXPORT_WORKER_ENABLED !== undefined
    && !["true", "false"].includes(env.ERPNEXT_POS_INVOICE_EXPORT_WORKER_ENABLED)
  ) {
    throw new Error("ERPNEXT_POS_INVOICE_EXPORT_WORKER_ENABLED must be set to true or false.");
  }
  if (
    env.ERPNEXT_POS_INVOICE_EXPORT_WORKER_ENABLED === "true"
    && env.ERPNEXT_POS_INVOICE_EXPORT_ENABLED !== "true"
  ) {
    throw new Error("ERPNext export worker requires ERPNEXT_POS_INVOICE_EXPORT_ENABLED=true.");
  }
  if (
    env.KDS_LOCAL_WRITES_ENABLED !== undefined
    && !["true", "false"].includes(env.KDS_LOCAL_WRITES_ENABLED)
  ) {
    throw new Error("KDS_LOCAL_WRITES_ENABLED must be set to true or false.");
  }
  if (
    env.KDS_KONG_WRITES_ENABLED !== undefined
    && !["true", "false"].includes(env.KDS_KONG_WRITES_ENABLED)
  ) {
    throw new Error("KDS_KONG_WRITES_ENABLED must be set to true or false.");
  }
  const localKdsWritesEnabled = env.KDS_LOCAL_WRITES_ENABLED === "true";
  const kongKdsWritesEnabled = env.KDS_KONG_WRITES_ENABLED === "true";
  if (localKdsWritesEnabled && env.NODE_ENV !== "development") {
    throw new Error("KDS_LOCAL_WRITES_ENABLED is allowed only in development.");
  }
  if (kongKdsWritesEnabled && env.NODE_ENV !== "production") {
    throw new Error("KDS_KONG_WRITES_ENABLED is allowed only in production.");
  }
  if (localKdsWritesEnabled && kongKdsWritesEnabled) {
    throw new Error("Local and Kong KDS write modes cannot both be enabled.");
  }
  if (localKdsWritesEnabled && !isLoopbackAddress(env.HOST || HOST)) {
    throw new Error("KDS_LOCAL_WRITES_ENABLED requires HOST to be a loopback address.");
  }
  const localKdsWriteOrigins = localKdsWritesEnabled ? getKdsWriteOrigins(env) : null;
  const requireHttps = env.NODE_ENV === "production" || env.REQUIRE_HTTPS === "true";
  const trustedProxies = (env.TRUSTED_PROXY || "")
    .split(",")
    .map((address) => address.trim())
    .filter(Boolean);
  if (trustedProxies.some((address) => net.isIP(address) === 0)) {
    throw new Error("TRUSTED_PROXY must contain only exact proxy IP addresses.");
  }
  const kdsKongProxyAddress = env.KDS_KONG_PROXY_IP;
  if (kongKdsWritesEnabled) {
    if (
      typeof kdsKongProxyAddress !== "string"
      || net.isIP(kdsKongProxyAddress) === 0
      || !trustedProxies.includes(kdsKongProxyAddress)
    ) {
      throw new Error("KDS_KONG_PROXY_IP must be a valid address listed in TRUSTED_PROXY.");
    }
  }
  if (requireHttps && trustedProxies.length === 0) {
    throw new Error("TRUSTED_PROXY must be configured when HTTPS is required.");
  }
  const allowedOrigins = new Set(
    (env.CORS_ORIGINS || "")
      .split(",")
      .map((origin) => origin.trim())
      .filter(Boolean),
  );
  const allowLocalDevelopmentOrigins = env.NODE_ENV !== "production"
    && !env.CORS_ORIGINS;
  const auth = createAuth({ pool, env });
  const erpNextService = createErpNextService({
    getClient: () => erpNextClient || createErpNextClient({ env }),
  });
  const app = express();
  app.set("trust proxy", trustedProxies);

  app.use(cors({
    credentials: true,
    origin(origin, callback) {
      if (!origin) return callback(null, true);
      return callback(null, isValidOrigin(
        origin,
        allowedOrigins,
        allowLocalDevelopmentOrigins,
      ));
    },
    allowedHeaders: ["Content-Type", "Idempotency-Key", "X-CSRF-Token", "X-KDS-Action"],
    exposedHeaders: ["Retry-After"],
    methods: ["GET", "POST", "PATCH", "OPTIONS"],
  }));
  app.use(express.json({ limit: "64kb" }));
  auth.registerRoutes(app);

  // HOME API
  app.get("/", (req, res) => {
  console.log("HOME ROUTE DETECTED");

  res.json({
    message: "Dough Me a Favor API is running!",
  });
  });

  // DATABASE HEALTH CHECK API
  app.get("/api/health", async (req, res) => {
  console.log("HEALTH ROUTE DETECTED");

  try {
    const result = await pool.query("SELECT NOW()");

    res.json({
      status: "success",
      message: "Database connected successfully!",
      databaseTime: result.rows[0].now,
    });
  } catch (error) {
    console.error("Database connection error:", error.message);

    res.status(500).json({
      status: "error",
      message: "Database connection failed.",
    });
  }
  });

  // GET ALL PRODUCTS API
  app.get("/api/products", async (req, res) => {
  console.log("PRODUCTS ROUTE DETECTED");

  try {
    const result = await pool.query(
      "SELECT * FROM products ORDER BY id ASC"
    );

    console.log("Products retrieved:", result.rows.length);

    res.json({
      status: "success",
      count: result.rows.length,
      products: result.rows,
    });
  } catch (error) {
    console.error("Products error:", error.message);

    res.status(500).json({
      status: "error",
      message: "Failed to retrieve products.",
    });
  }
  });

  // CREATE ORDER API
  const createOrder = async (req, res) => {
  const { order_type: orderType, payment_method: paymentMethod, items } = req.body || {};
  let idempotencyKey;
  if (!ORDER_TYPES.has(orderType)) {
    return res.status(400).json({
      status: "error",
      message: "order_type must be DINE_IN or TAKE_OUT.",
    });
  }
  if (typeof paymentMethod !== "string" || !PAYMENT_METHODS.has(paymentMethod.toUpperCase())) {
    return res.status(400).json({
      status: "error",
      message: "payment_method must be CASH or GCash.",
    });
  }
  if (!Array.isArray(items) || items.length === 0) {
    return res.status(400).json({
      status: "error",
      message: "At least one order item is required.",
    });
  }
  try {
    idempotencyKey = getIdempotencyKey(req);
  } catch (error) {
    return res.status(error.status || 400).json({
      status: "error",
      message: error.message,
    });
  }

  let normalizedRequest;
  try {
    normalizedRequest = normalizeOrderRequest(orderType, paymentMethod, items);
  } catch (error) {
    return res.status(error.status || 400).json({
      status: "error",
      message: error.message,
    });
  }
  const createdByStaffUserId = req.staff?.id ?? null;
  const requestHash = hashOrderRequest(normalizedRequest, createdByStaffUserId);

  let client;
  let transactionStarted = false;
  try {
    client = await pool.connect();
    await client.query("BEGIN");
    transactionStarted = true;

    const existingReplay = await findIdempotentReplay(client, idempotencyKey, requestHash);
    if (existingReplay) {
      if (existingReplay.conflict) {
        await client.query("ROLLBACK");
        transactionStarted = false;
        return res.status(409).json({
          status: "error",
          code: "IDEMPOTENCY_KEY_REUSED",
          message: "This Idempotency-Key was already used for a different order.",
        });
      }
      await client.query("COMMIT");
      transactionStarted = false;
      return res.status(200).json({
        status: "success",
        order: existingReplay.order,
      });
    }

    const normalizedItems = [];
    for (const item of normalizedRequest.items) {
      const quantity = item.quantity;
      const productResult = await client.query(
        `SELECT id, name, category, price, is_available
         FROM products
         WHERE id = $1
         FOR SHARE`,
        [item.product_id],
      );
      const product = productResult.rows[0];
      if (!product) {
        throw new RequestError(404, `Product ${item.product_id} was not found.`);
      }
      if (!product.is_available) {
        throw new RequestError(409, `Product ${product.id} is currently unavailable.`);
      }

      const isBarkadaCombo =
        product.category === "Combos" && /^Barkada Combo(?:\s|$)/i.test(product.name);
      let selectedPizzaNames = [];
      if (isBarkadaCombo) {
        if (!Array.isArray(item.selected_pizza_ids) || item.selected_pizza_ids.length !== 2) {
          throw new RequestError(400, "Barkada Combo requires exactly two whole pizza selections.");
        }
        selectedPizzaNames = [];
        for (const selectedId of item.selected_pizza_ids) {
          if (!Number.isSafeInteger(selectedId) || selectedId <= 0) {
            throw new RequestError(400, "Barkada Combo selections must use valid product IDs.");
          }
          const pizzaResult = await client.query(
            `SELECT id, name, category, is_available
             FROM products
             WHERE id = $1
             FOR SHARE`,
            [selectedId],
          );
          const pizza = pizzaResult.rows[0];
          if (!pizza || pizza.category !== "Pizza" || !/\(Whole\)$/i.test(pizza.name)) {
            throw new RequestError(400, "Barkada Combo selections must be whole pizza products.");
          }
          if (!pizza.is_available) {
            throw new RequestError(409, `Selected pizza ${pizza.id} is currently unavailable.`);
          }
          selectedPizzaNames.push(pizza.name.replace(/\s+\(Whole\)$/i, ""));
        }
      } else if (item.selected_pizza_ids !== undefined) {
        throw new RequestError(400, "selected_pizza_ids is only valid for Barkada Combo.");
      }

      normalizedItems.push(normalizeProductItem(product, quantity, selectedPizzaNames));
    }

    const subtotalCents = normalizedItems.reduce((sum, item) => sum + item.subtotalCents, 0n);
    if (subtotalCents > 9999999999n) {
      throw new RequestError(400, "The order total exceeds the supported amount.");
    }
    const subtotal = fromCents(subtotalCents);
    const orderNumber = `A-${crypto.randomBytes(12).toString("hex").toUpperCase()}`;
    const canonicalPaymentMethod = PAYMENT_METHODS.get(paymentMethod.toUpperCase());

const orderResult = await client.query(
  `INSERT INTO orders (
     order_number, order_type, order_status, payment_status,
     total_amount, payment_method, subtotal, created_by_staff_user_id
   )
   VALUES ($1, $2, 'PENDING', 'PENDING', $3, $4, $5, $6)
   RETURNING id, order_number,
             display_order_date, display_order_number,
             order_type, order_status, payment_status,
             payment_method, subtotal, total_amount,
             created_at AT TIME ZONE 'UTC' AS created_at,
             updated_at AT TIME ZONE 'UTC' AS updated_at`,
  [
    orderNumber,
    orderType,
    subtotal,
    canonicalPaymentMethod,
    subtotal,
    createdByStaffUserId,
  ],
);

    const order = orderResult.rows[0];

    const savedItems = [];
    for (const item of normalizedItems) {
      const itemResult = await client.query(
        `INSERT INTO order_items (
           order_id, product_id, product_name, variation, quantity, unit_price
         )
         VALUES ($1, $2, $3, $4, $5, $6)
         RETURNING id, unit_price, subtotal`,
        [
          order.id,
          item.productId,
          item.name,
          item.variation,
          item.quantity,
          fromCents(item.unitCents),
        ],
      );
      savedItems.push(itemResult.rows[0]);
    }

    const claimResult = await client.query(
      `INSERT INTO public.order_idempotency_keys (idempotency_key, request_hash, order_id)
       VALUES ($1, $2, $3)
       ON CONFLICT (idempotency_key) DO NOTHING
       RETURNING idempotency_key`,
      [idempotencyKey, requestHash, order.id],
    );
    if (claimResult.rowCount === 0) {
      await client.query("ROLLBACK");
      transactionStarted = false;

      await client.query("BEGIN");
      transactionStarted = true;
      const concurrentReplay = await findIdempotentReplay(client, idempotencyKey, requestHash);
      if (!concurrentReplay) {
        throw new Error("The concurrent idempotency key claim could not be resolved.");
      }
      if (concurrentReplay.conflict) {
        await client.query("ROLLBACK");
        transactionStarted = false;
        return res.status(409).json({
          status: "error",
          code: "IDEMPOTENCY_KEY_REUSED",
          message: "This Idempotency-Key was already used for a different order.",
        });
      }
      await client.query("COMMIT");
      transactionStarted = false;
      return res.status(200).json({
        status: "success",
        order: concurrentReplay.order,
      });
    }

    await client.query("COMMIT");
    transactionStarted = false;
    return res.status(201).json({
      status: "success",
      order: serializeOrder(order, normalizedItems.map((item, index) => ({
        id: savedItems[index].id,
        product_id: item.productId,
        name: item.name,
        product_name: item.name,
        variation: item.variation,
        quantity: item.quantity,
        unitPrice: savedItems[index].unit_price,
        unit_price: savedItems[index].unit_price,
        subtotal: savedItems[index].subtotal,
      }))),
    });
  } catch (error) {
    if (transactionStarted && client) {
      try {
        await client.query("ROLLBACK");
      } catch (rollbackError) {
        console.error("Order transaction rollback failed:", rollbackError.message);
      }
    }
    if (error instanceof RequestError) {
      return res.status(error.status).json({ status: "error", message: error.message });
    }
    if (error.code === "23505") {
      return res.status(409).json({
        status: "error",
        message: "A conflicting order number was generated. Please retry the order.",
      });
    }
    console.error("Order creation failed:", error.message);
    return res.status(500).json({
      status: "error",
      message: "Failed to create order.",
    });
  } finally {
    if (client) client.release();
  }
  };

  app.post("/api/orders", createOrder);
  app.post(
    "/api/cashier/orders",
    auth.requireTrustedOrigin,
    ...auth.requireRoles("ADMIN", "CASHIER"),
    auth.requireCsrf,
    createOrder,
  );

  app.post(
    "/api/orders/:orderNumber/payments",
    auth.requireTrustedOrigin,
    ...auth.requireRoles("ADMIN", "CASHIER"),
    auth.requireCsrf,
    async (req, res) => {
      let idempotencyKey;
      let normalizedRequest;
      try {
        idempotencyKey = getIdempotencyKey(req);
        normalizedRequest = normalizePaymentRequest(req.params.orderNumber, req.body);
      } catch (error) {
        return res.status(error.status || 400).json({
          status: "error",
          code: error.code || "INVALID_PAYMENT_REQUEST",
          message: error.message,
        });
      }

      const requestHash = hashPaymentRequest(normalizedRequest);
      let client;
      let transactionStarted = false;
      try {
        client = await pool.connect();
        await client.query("BEGIN");
        transactionStarted = true;

        const existingReplay = await findPaymentReplay(client, idempotencyKey, requestHash);
        if (existingReplay) {
          if (existingReplay.conflict) {
            await client.query("ROLLBACK");
            transactionStarted = false;
            return res.status(409).json({
              status: "error",
              code: "IDEMPOTENCY_KEY_REUSED",
              message: "This Idempotency-Key was already used for a different payment request.",
            });
          }
          await client.query("COMMIT");
          transactionStarted = false;
          return res.status(200).json({
            status: "success",
            payment: existingReplay.payment,
            order: existingReplay.order,
          });
        }

        const orderResult = await client.query(
          `SELECT id, order_number, order_type, order_status, payment_status,
                  payment_method, subtotal, total_amount,
                  created_at AT TIME ZONE 'UTC' AS created_at,
                  updated_at AT TIME ZONE 'UTC' AS updated_at
           FROM public.orders
           WHERE order_number = $1
           FOR UPDATE`,
          [normalizedRequest.order_number],
        );
        const order = orderResult.rows[0];
        if (!order) {
          throw new RequestError(404, "Order not found.", "ORDER_NOT_FOUND");
        }

        const concurrentReplay = await findPaymentReplay(client, idempotencyKey, requestHash);
        if (concurrentReplay) {
          if (concurrentReplay.conflict) {
            throw new RequestError(
              409,
              "This Idempotency-Key was already used for a different payment request.",
              "IDEMPOTENCY_KEY_REUSED",
            );
          }
          await client.query("COMMIT");
          transactionStarted = false;
          return res.status(200).json({
            status: "success",
            payment: concurrentReplay.payment,
            order: concurrentReplay.order,
          });
        }

        if (String(order.payment_status).trim().toUpperCase() !== "PENDING") {
          throw new RequestError(409, "This order is not pending payment.", "ORDER_ALREADY_PAID");
        }

        const dueCents = toCents(order.total_amount, "order total");
        const amountReceivedCents = normalizedRequest.payment_method === "CASH"
          ? normalizedRequest.amountReceivedCents
          : dueCents;
        if (amountReceivedCents < dueCents) {
          throw new RequestError(
            422,
            "Amount received must cover the amount due.",
            "INSUFFICIENT_CASH",
          );
        }
        const changeCents = amountReceivedCents - dueCents;

        const paymentResult = await client.query(
          `INSERT INTO public.payments (
             order_id, payment_method, amount, payment_status, reference_number,
             paid_at, amount_received, change_amount, recorded_by_staff_user_id,
             idempotency_key, request_hash
           )
           VALUES ($1, $2, $3, 'PAID', $4, CURRENT_TIMESTAMP, $5, $6, $7, $8, $9)
           ON CONFLICT (idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING
           RETURNING id, order_id, payment_method, amount, payment_status,
                     reference_number,
                     paid_at AT TIME ZONE 'UTC' AS paid_at,
                     created_at AT TIME ZONE 'UTC' AS created_at,
                     amount_received, change_amount, recorded_by_staff_user_id`,
          [
            order.id,
            normalizedRequest.payment_method,
            fromCents(dueCents),
            normalizedRequest.referenceNumber || null,
            fromCents(amountReceivedCents),
            fromCents(changeCents),
            req.staff.id,
            idempotencyKey,
            requestHash,
          ],
        );

        if (paymentResult.rows.length === 0) {
          const racedReplay = await findPaymentReplay(client, idempotencyKey, requestHash);
          if (!racedReplay) throw new Error("The concurrent payment idempotency claim could not be resolved.");
          if (racedReplay.conflict) {
            throw new RequestError(
              409,
              "This Idempotency-Key was already used for a different payment request.",
              "IDEMPOTENCY_KEY_REUSED",
            );
          }
          await client.query("COMMIT");
          transactionStarted = false;
          return res.status(200).json({
            status: "success",
            payment: racedReplay.payment,
            order: racedReplay.order,
          });
        }

        const updateResult = await client.query(
          `UPDATE public.orders
           SET payment_status = 'PAID',
               payment_method = $1,
               updated_at = CURRENT_TIMESTAMP
           WHERE id = $2
             AND UPPER(BTRIM(payment_status)) = 'PENDING'
           RETURNING id`,
          [normalizedRequest.payment_method, order.id],
        );
        if (updateResult.rows.length !== 1) {
          throw new RequestError(409, "This order is not pending payment.", "ORDER_ALREADY_PAID");
        }

        if (env.ERPNEXT_POS_INVOICE_EXPORT_ENABLED === "true") {
          await client.query(
            `INSERT INTO public.erpnext_pos_invoice_exports (payment_id, order_id)
             VALUES ($1, $2)
             ON CONFLICT (payment_id) DO NOTHING`,
            [paymentResult.rows[0].id, order.id],
          );
        }

        const updatedOrder = await getOrderRecordById(client, order.id);
        if (!updatedOrder) throw new Error("The updated payment order could not be loaded.");
        const responseOrder = await serializeOrderWithItems(client, updatedOrder);
        const payment = serializePayment(paymentResult.rows[0]);

        await client.query("COMMIT");
        transactionStarted = false;
        return res.status(201).json({
          status: "success",
          payment,
          order: responseOrder,
        });
      } catch (error) {
        if (transactionStarted && client) {
          try {
            await client.query("ROLLBACK");
          } catch (rollbackError) {
            console.error("Payment transaction rollback failed:", rollbackError.message);
          }
        }
        if (error instanceof RequestError) {
          return res.status(error.status).json({
            status: "error",
            code: error.code || "PAYMENT_REQUEST_FAILED",
            message: error.message,
          });
        }
        if (error.code === "23505") {
          if (error.constraint === "payments_gcash_reference_key") {
            return res.status(409).json({
              status: "error",
              code: "GCASH_REFERENCE_ALREADY_USED",
              message: "This GCash reference has already been recorded.",
            });
          }
          if (error.constraint === "payments_one_paid_per_order_idx") {
            return res.status(409).json({
              status: "error",
              code: "ORDER_ALREADY_PAID",
              message: "This order already has a successful payment.",
            });
          }
          return res.status(409).json({
            status: "error",
            code: "PAYMENT_CONFLICT",
            message: "The payment conflicts with an existing record.",
          });
        }
        if (error.code === "23503") {
          return res.status(409).json({
            status: "error",
            code: "STAFF_ATTRIBUTION_UNAVAILABLE",
            message: "The payment could not be attributed to the signed-in staff account.",
          });
        }
        console.error("Payment recording failed:", error.message);
        return res.status(500).json({
          status: "error",
          code: "PAYMENT_RECORDING_FAILED",
          message: "Failed to record payment.",
        });
      } finally {
        if (client) client.release();
      }
    },
  );

  app.patch(
    "/api/cashier/orders/:orderNumber/collection",
    auth.requireTrustedOrigin,
    ...auth.requireRoles("ADMIN", "CASHIER"),
    auth.requireCsrf,
    async (req, res) => {
      res.set("Cache-Control", "no-store");

      const body = req.body;
      if (!body || typeof body !== "object" || Array.isArray(body)) {
        return res.status(400).json({
          status: "error",
          code: "HANDOFF_CONFIRMATION_REQUIRED",
          message: "Confirm that the order was physically handed to the customer.",
        });
      }
      if (Object.keys(body).some((field) => field !== "cashier_confirms_handed_to_customer")) {
        return res.status(400).json({
          status: "error",
          code: "INVALID_COLLECTION_REQUEST",
          message: "The collection request contains unsupported fields.",
        });
      }
      if (body.cashier_confirms_handed_to_customer !== true) {
        return res.status(400).json({
          status: "error",
          code: "HANDOFF_CONFIRMATION_REQUIRED",
          message: "Confirm that the order was physically handed to the customer.",
        });
      }

      const orderNumber = String(req.params.orderNumber || "").trim().toUpperCase();
      if (!orderNumber || orderNumber.length > 30) {
        return res.status(400).json({
          status: "error",
          code: "INVALID_ORDER_NUMBER",
          message: "A valid order number is required.",
        });
      }

      try {
        const result = await pool.query(
          `UPDATE public.orders
           SET order_status = 'COLLECTED',
               collected_at = CURRENT_TIMESTAMP,
               collected_by_staff_user_id = $2
           WHERE order_number = $1
             AND UPPER(BTRIM(payment_status)) = 'PAID'
             AND order_status = 'READY'
             AND collected_at IS NULL
           RETURNING display_order_number, order_status, collected_at`,
          [orderNumber, req.staff.id],
        );

        if (result.rows.length !== 1) {
          return res.status(409).json({
            status: "error",
            code: "ORDER_NOT_ELIGIBLE_OR_STALE",
            message: "Only a paid READY order can be collected once.",
          });
        }

        const order = result.rows[0];
        return res.json({
          status: "success",
          order: {
            display_order_number: order.display_order_number == null
              ? null
              : String(order.display_order_number).padStart(3, "0"),
            order_status: order.order_status,
            collected_at: order.collected_at,
          },
        });
      } catch (error) {
        if (error.code === "23503") {
          return res.status(409).json({
            status: "error",
            code: "STAFF_ATTRIBUTION_UNAVAILABLE",
            message: "Collection could not be attributed to the signed-in staff account.",
          });
        }
        console.error("Order collection failed:", error.message);
        return res.status(500).json({
          status: "error",
          code: "ORDER_COLLECTION_FAILED",
          message: "Failed to mark the order collected.",
        });
      }
    },
  );

  app.get("/api/cashier/metrics", ...auth.requireRoles("ADMIN", "CASHIER"), async (req, res) => {
    try {
      const result = await pool.query(
        `WITH manila_business_day AS (
           SELECT (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Manila')::date AS business_date
         ),
         utc_bounds AS (
           SELECT business_date,
                  ((business_date::timestamp AT TIME ZONE 'Asia/Manila')
                    AT TIME ZONE 'UTC') AS start_utc,
                  (((business_date + 1)::timestamp AT TIME ZONE 'Asia/Manila')
                    AT TIME ZONE 'UTC') AS end_utc,
                  ((business_date + 1)::timestamp AT TIME ZONE 'Asia/Manila')
                    AS next_refresh_at
           FROM manila_business_day
         )
         SELECT TO_CHAR(bounds.business_date, 'YYYY-MM-DD') AS business_date,
                ROUND(COALESCE(SUM(payment.amount), 0::numeric), 2)::text
                  AS settled_today,
                bounds.next_refresh_at
         FROM utc_bounds AS bounds
         LEFT JOIN public.payments AS payment
           ON UPPER(BTRIM(payment.payment_status)) = 'PAID'
          AND payment.paid_at >= bounds.start_utc
          AND payment.paid_at < bounds.end_utc
         GROUP BY bounds.business_date, bounds.next_refresh_at`,
      );
      const metrics = result.rows[0];
      return res.json({
        status: "success",
        settled_today: metrics.settled_today,
        business_date: metrics.business_date,
        next_refresh_at: metrics.next_refresh_at,
      });
    } catch (error) {
      console.error("Cashier metrics retrieval failed:", error.message);
      return res.status(500).json({
        status: "error",
        message: "Failed to retrieve cashier metrics.",
      });
    }
  });

  app.get("/api/customer-order-display/orders", async (req, res) => {
    res.set("Cache-Control", "no-store");

    try {
      const result = await pool.query(
        `SELECT o.display_order_number, o.order_status
         FROM public.orders AS o
         WHERE o.display_order_date =
               (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Manila')::date
           AND UPPER(BTRIM(o.payment_status)) = 'PAID'
           AND o.order_status = ANY($1::varchar[])
           AND o.collected_at IS NULL
         ORDER BY o.display_order_number ASC`,
        [["PREPARING", "READY"]],
      );
      const orders = {
        preparing: [],
        please_collect: [],
      };

      for (const order of result.rows) {
        if (order.order_status === "PREPARING") {
          orders.preparing.push(String(order.display_order_number).padStart(3, "0"));
        } else if (order.order_status === "READY") {
          orders.please_collect.push(String(order.display_order_number).padStart(3, "0"));
        }
      }

      return res.json({ status: "success", orders });
    } catch (error) {
      console.error("Customer order display retrieval failed:", error.message);
      return res.status(500).json({
        status: "error",
        message: "Failed to retrieve customer order display orders.",
      });
    }
  });

  app.get("/api/kitchen/orders", async (req, res) => {
    res.set({
      "Cache-Control": "no-store, no-cache, must-revalidate",
      Pragma: "no-cache",
      Expires: "0",
    });

    try {
      const result = await pool.query(
        `WITH manila_business_date AS (
           SELECT (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Manila')::date AS business_date
         )
         SELECT TO_CHAR(day.business_date, 'YYYY-MM-DD') AS business_date,
                TO_CHAR(o.display_order_date, 'YYYY-MM-DD') AS display_order_date,
                o.display_order_number,
                o.order_type,
                o.created_at AT TIME ZONE 'UTC' AS created_at,
                o.order_status,
                COALESCE(item.product_name, product.name) AS item_name,
                COALESCE(item.variation, '') AS item_variation,
                item.quantity AS item_quantity
         FROM manila_business_date AS day
         LEFT JOIN public.orders AS o
           ON o.display_order_date = day.business_date
          AND UPPER(BTRIM(o.payment_status)) = $1
          AND o.order_status = ANY($2::varchar[])
         LEFT JOIN public.order_items AS item ON item.order_id = o.id
         LEFT JOIN public.products AS product ON product.id = item.product_id
         ORDER BY o.created_at ASC, o.id ASC, item.id ASC`,
        ["PAID", ["PENDING", "PREPARING", "READY"]],
      );

      const firstRow = result.rows[0];
      const groups = {
        PENDING: new Map(),
        PREPARING: new Map(),
        READY: new Map(),
      };

      for (const row of result.rows) {
        if (row.display_order_number == null || !groups[row.order_status]) continue;

        const key = `${row.display_order_date}:${row.display_order_number}`;
        let order = groups[row.order_status].get(key);
        if (!order) {
          order = {
            display_order_number: row.display_order_number,
            display_order_date: row.display_order_date,
            order_type: row.order_type,
            created_at: row.created_at,
            items: [],
          };
          groups[row.order_status].set(key, order);
        }

        if (row.item_name != null) {
          order.items.push({
            name: row.item_name,
            variation: row.item_variation,
            quantity: row.item_quantity,
          });
        }
      }

      const serializeGroup = (group) =>
        [...group.values()].map(serializeKitchenOrder);

      return res.json({
        status: "success",
        business_date: firstRow?.business_date ?? null,
        orders: {
          payment: serializeGroup(groups.PENDING),
          preparing: serializeGroup(groups.PREPARING),
          ready: serializeGroup(groups.READY),
        },
      });
    } catch (error) {
      console.error("Kitchen order retrieval failed:", error.message);
      return res.status(500).json({
        status: "error",
        message: "Failed to retrieve kitchen orders.",
      });
    }
  });

  const kdsStatusWriteMiddleware = localKdsWritesEnabled
    ? [createKdsLocalRequestGuard(localKdsWriteOrigins)]
    : kongKdsWritesEnabled
      ? [
          auth.requireSecureTransport,
          auth.requireTrustedOrigin,
          createKdsKongRequestGuard(kdsKongProxyAddress),
        ]
      : [
        auth.requireSecureTransport,
        auth.requireTrustedOrigin,
        ...auth.requireRoles("KITCHEN"),
        auth.requireCsrf,
      ];
  app.patch(
    "/api/kitchen/orders/:displayOrderDate/:displayOrderNumber/status",
    ...kdsStatusWriteMiddleware,
    async (req, res) => {
      res.set("Cache-Control", "no-store");

      if (
        req.get("X-KDS-Action") !== "status-transition"
        || !req.is("application/json")
      ) {
        return res.status(400).json({
          status: "error",
          code: "KDS_ACTION_HEADER_REQUIRED",
          message: "A JSON status-transition request is required.",
        });
      }

      const { expected_status: expectedStatus, next_status: nextStatus } = req.body || {};
      if (KDS_STATUS_TRANSITIONS[expectedStatus] !== nextStatus) {
        return res.status(400).json({
          status: "error",
          code: "INVALID_STATUS_TRANSITION",
          message: "Only PENDING to PREPARING and PREPARING to READY are allowed.",
        });
      }

      const { displayOrderDate, displayOrderNumber } = req.params;
      if (
        !isValidKitchenOrderDate(displayOrderDate)
        || !/^\d{1,9}$/.test(displayOrderNumber)
        || Number(displayOrderNumber) <= 0
      ) {
        return res.status(400).json({
          status: "error",
          code: "INVALID_KITCHEN_ORDER",
          message: "A valid Kitchen order date and number are required.",
        });
      }

      try {
        const result = await pool.query(
          `UPDATE public.orders
           SET order_status = $1
           WHERE display_order_date = $2::date
             AND display_order_number = $3
             AND display_order_date = (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Manila')::date
             AND UPPER(BTRIM(payment_status)) = 'PAID'
             AND order_status = $4
           RETURNING display_order_date, display_order_number, order_status`,
          [
            nextStatus,
            displayOrderDate,
            Number(displayOrderNumber),
            expectedStatus,
          ],
        );

        if (result.rows.length !== 1) {
          return res.status(409).json({
            status: "error",
            code: "ORDER_NOT_ELIGIBLE_OR_STALE",
            message: "The order is no longer eligible or its status has changed. Refresh the board.",
          });
        }

        const order = result.rows[0];
        return res.json({
          status: "success",
          order: {
            display_order_date: displayOrderDate,
            display_order_number: String(order.display_order_number).padStart(3, "0"),
            order_status: order.order_status,
          },
        });
      } catch (error) {
        console.error("Kitchen order status update failed:", error.message);
        return res.status(500).json({
          status: "error",
          code: "KITCHEN_STATUS_UPDATE_FAILED",
          message: "Unable to update Kitchen order status.",
        });
      }
    },
  );

  // GET ORDERS API
  app.get("/api/orders", ...auth.requireRoles("ADMIN", "CASHIER"), async (req, res) => {
  let client;
  try {
    client = await pool.connect();
    const result = await client.query(

`SELECT id, order_number, display_order_date, display_order_number,
        order_type, order_status, payment_status,
        payment_method, subtotal, total_amount,
        created_at AT TIME ZONE 'UTC' AS created_at,
        updated_at AT TIME ZONE 'UTC' AS updated_at
 FROM orders
 ORDER BY created_at DESC, id DESC`,
);

    const itemsByOrder = await getOrderItems(// Staff-only order detail// Staff-only order detail
      client,
      result.rows.map((order) => order.id),
    );
    return res.json({
      status: "success",
      count: result.rows.length,
      orders: result.rows.map((order) =>
        serializeOrder(order, itemsByOrder.get(order.id) || [])),
    });
  } catch (error) {
    console.error("Orders retrieval failed:", error.message);
    return res.status(500).json({
      status: "error",
      message: "Failed to retrieve orders.",
    });
  } finally {
    if (client) client.release();
  }
  });

  // Staff-only order detail; kiosk receipts use the order returned by POST /api/orders.
  app.get("/api/orders/:orderNumber", ...auth.requireRoles("ADMIN", "CASHIER"), async (req, res) => {
  let client;
  try {
    client = await pool.connect();
    const result = await client.query(
  `SELECT id, order_number, display_order_date, display_order_number,
          order_type, order_status, payment_status,
          payment_method, subtotal, total_amount,
          created_at AT TIME ZONE 'UTC' AS created_at,
          updated_at AT TIME ZONE 'UTC' AS updated_at
   FROM orders
   WHERE order_number = $1`,
  [req.params.orderNumber],
);

    if (result.rows.length === 0) {
      return res.status(404).json({
        status: "error",
        message: "Order not found.",
      });
    }
    const order = result.rows[0];
    return res.json({
      status: "success",
      order: await serializeOrderWithItems(client, order),
    });
  } catch (error) {
    console.error("Order retrieval failed:", error.message);
    return res.status(500).json({
      status: "error",
      message: "Failed to retrieve order.",
    });
  } finally {
    if (client) client.release();
  }
  });

  app.get(
    "/api/admin/payment-records/:orderNumber",
    ...auth.requireRoles("ADMIN"),
    async (req, res) => {
      res.set("Cache-Control", "no-store");
      let client;
      try {
        client = await pool.connect();
        const result = await client.query(
          `SELECT id, order_number, display_order_date, display_order_number,
                  order_type, order_status, payment_status,
                  payment_method, subtotal, total_amount,
                  created_at AT TIME ZONE 'UTC' AS created_at,
                  updated_at AT TIME ZONE 'UTC' AS updated_at
           FROM orders
           WHERE order_number = $1`,
          [req.params.orderNumber],
        );
        if (result.rows.length === 0) {
          return res.status(404).json({
            status: "error",
            message: "Order not found.",
          });
        }
        return res.json({
          status: "success",
          order: await serializeOrderWithPaymentHistory(client, result.rows[0]),
        });
      } catch (error) {
        console.error("Admin payment record lookup failed:", error.message);
        return res.status(500).json({
          status: "error",
          message: "Failed to retrieve payment records.",
        });
      } finally {
        if (client) client.release();
      }
    },
  );

  app.get(
    "/api/admin/erpnext/connection",
    ...auth.requireRoles("ADMIN"),
    async (req, res) => {
      res.set("Cache-Control", "no-store");

      try {
        const result = await erpNextService.checkConnection();

        return res.json({
          status: "success",
          ...result,
        });
      } catch (error) {
        console.error(
          "ERPNext connection check failed:",
          error?.code || "UNKNOWN",
        );

        const unavailableCodes = [
          "ERPNEXT_NOT_CONFIGURED",
          "ERPNEXT_INVALID_URL",
          "ERPNEXT_FETCH_UNAVAILABLE",
        ];

        if (unavailableCodes.includes(error?.code)) {
          return res.status(503).json({
            status: "error",
            connected: false,
            message: "ERPNext connection is unavailable.",
          });
        }

        if (error?.code === "ERPNEXT_IDENTITY_MISMATCH") {
          return res.status(502).json({
            status: "error",
            connected: false,
            message: "ERPNext integration account verification failed.",
          });
        }

        return res.status(502).json({
          status: "error",
          connected: false,
          message: "Unable to verify ERPNext connection.",
        });
      }
    },
  );

  app.post(
    "/api/admin/erpnext/sync-products",
    auth.requireSecureTransport,
    auth.requireTrustedOrigin,
    ...auth.requireRoles("ADMIN"),
    auth.requireCsrf,
    async (req, res) => {
      res.set("Cache-Control", "no-store");

      let client;
      let transactionStarted = false;

      try {
        const productResult = await pool.query(
          `SELECT id, name, category, price, erpnext_item_code
           FROM public.products
           ORDER BY id ASC`,
        );

        const products = productResult.rows;

        if (
          !Array.isArray(products)
          || products.length !== 20
          || products.some((product) =>
            !product.erpnext_item_code
            || !String(product.erpnext_item_code).trim()
          )
        ) {
          return res.status(409).json({
            status: "error",
            message: "Local product catalog is incomplete or has invalid mappings.",
          });
        }

        const dateResult = await pool.query(
          `SELECT TO_CHAR(
             (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Manila')::date,
             'YYYY-MM-DD'
           ) AS as_of_date`,
        );

        const asOfDate = dateResult.rows?.[0]?.as_of_date;

        const validatedCatalog =
          await erpNextService.getValidatedCatalog({
            products,
            asOfDate,
          });

        if (
          !Array.isArray(validatedCatalog)
          || validatedCatalog.length !== 20
        ) {
          return res.status(502).json({
            status: "error",
            message: "ERPNext catalog validation failed.",
          });
        }

        const validatedById = new Map(
          validatedCatalog.map((item) => [item.productId, item]),
        );

        if (
          validatedById.size !== 20
          || products.some((product) => {
            const item = validatedById.get(product.id);
            return (
              !item
              || item.erpnextItemCode !== product.erpnext_item_code
              || !Number.isFinite(item.price)
              || item.price <= 0
            );
          })
        ) {
          return res.status(502).json({
            status: "error",
            message: "ERPNext catalog validation failed.",
          });
        }

        client = await pool.connect();
        await client.query("BEGIN");
        transactionStarted = true;

        const lockedResult = await client.query(
          `SELECT id, name, category, price, erpnext_item_code
           FROM public.products
           ORDER BY id ASC
           FOR UPDATE`,
        );

        const lockedProducts = lockedResult.rows;

        const sameCatalog =
          Array.isArray(lockedProducts)
          && lockedProducts.length === products.length
          && products.every((original, index) => {
            const current = lockedProducts[index];

            return (
              current
              && Number(current.id) === Number(original.id)
              && current.name === original.name
              && current.category === original.category
              && current.erpnext_item_code === original.erpnext_item_code
              && Math.round(Number(current.price) * 100)
                === Math.round(Number(original.price) * 100)
            );
          });

        if (!sameCatalog) {
          const conflict = new Error("Product catalog changed during validation.");
          conflict.code = "PRODUCT_SYNC_CONFLICT";
          throw conflict;
        }

        let updated = 0;
        let unchanged = 0;

        for (const product of products) {
          const validated = validatedById.get(product.id);

          const currentCents = Math.round(Number(product.price) * 100);
          const erpNextCents = Math.round(validated.price * 100);

          if (currentCents === erpNextCents) {
            unchanged += 1;
            continue;
          }

          const updateResult = await client.query(
            `UPDATE public.products
             SET price = $3
             WHERE id = $1
               AND erpnext_item_code = $2`,
            [
              product.id,
              product.erpnext_item_code,
              validated.price,
            ],
          );

          if (updateResult.rowCount !== 1) {
            const conflict = new Error("Product update conflict.");
            conflict.code = "PRODUCT_SYNC_CONFLICT";
            throw conflict;
          }

          updated += 1;
        }

        await client.query("COMMIT");
        transactionStarted = false;

        return res.json({
          status: "success",
          checked: 20,
          updated,
          unchanged,
          asOfDate,
        });
      } catch (error) {
        if (transactionStarted && client) {
          try {
            await client.query("ROLLBACK");
          } catch (rollbackError) {
            console.error(
              "ERPNext product sync rollback failed:",
              rollbackError?.code || "UNKNOWN",
            );
          }
        }

        console.error(
          "ERPNext product sync failed:",
          error?.code || "UNKNOWN",
        );

        if (error?.code === "PRODUCT_SYNC_CONFLICT") {
          return res.status(409).json({
            status: "error",
            message: "Product catalog changed. Please retry the sync.",
          });
        }

        const unavailableCodes = [
          "ERPNEXT_NOT_CONFIGURED",
          "ERPNEXT_INVALID_URL",
          "ERPNEXT_FETCH_UNAVAILABLE",
        ];

        if (unavailableCodes.includes(error?.code)) {
          return res.status(503).json({
            status: "error",
            message: "ERPNext is currently unavailable.",
          });
        }

        if (error?.code?.startsWith("ERPNEXT_")) {
          return res.status(502).json({
            status: "error",
            message: "ERPNext catalog validation failed.",
          });
        }

        return res.status(500).json({
          status: "error",
          message: "Product synchronization failed.",
        });
      } finally {
        if (client) {
          client.release();
        }
      }
    },
  );
  return app;
}

function startErpNextExportWorker({
  pool = defaultPool,
  env = process.env,
  erpNextClient,
  intervalMs = 5000,
  createWorker = createErpNextExportWorker,
  setTimeoutImpl = setTimeout,
  clearTimeoutImpl = clearTimeout,
} = {}) {
  if (env.ERPNEXT_POS_INVOICE_EXPORT_WORKER_ENABLED !== "true") {
    return Object.freeze({
      enabled: false,
      stop() {},
    });
  }

  if (env.ERPNEXT_POS_INVOICE_EXPORT_ENABLED !== "true") {
    throw new Error("ERPNext export worker requires ERPNEXT_POS_INVOICE_EXPORT_ENABLED=true.");
  }

  if (
    !env.ERPNEXT_BASE_URL
    || !env.ERPNEXT_API_KEY
    || !env.ERPNEXT_API_SECRET
  ) {
    throw new Error("ERPNext export worker requires complete ERPNext API configuration.");
  }

  if (!Number.isSafeInteger(intervalMs) || intervalMs < 250 || intervalMs > 60000) {
    throw new Error("ERPNext export worker interval is invalid.");
  }

  const worker = createWorker({
    pool,
    env,
    getClient: () => erpNextClient || createErpNextClient({ env }),
  });

  let stopped = false;
  let running = false;
  let timer = null;

  async function tick() {
    if (stopped || running) return;
    running = true;

    try {
      await worker.processNextExport();
    } catch (error) {
      console.error(
        "ERPNext export worker cycle failed:",
        error?.code || "UNKNOWN",
      );
    } finally {
      running = false;
      if (!stopped) timer = setTimeoutImpl(tick, intervalMs);
    }
  }

  timer = setTimeoutImpl(tick, 0);

  return Object.freeze({
    enabled: true,
    stop() {
      stopped = true;
      if (timer !== null) clearTimeoutImpl(timer);
      timer = null;
    },
  });
}
if (require.main === module) {
  const app = createApp();
  const erpNextExportWorker = startErpNextExportWorker({
    pool: defaultPool,
    env: process.env,
  });
  const server = app.listen(PORT, HOST, () => {
    console.log("--------------------------------");
    console.log("DOUGH ME A FAVOR BACKEND");
    console.log("--------------------------------");
    console.log(`Server listening on ${HOST}:${PORT}`);
    console.log("Registered API routes:");
    console.log("GET /");
    console.log("GET /api/health");
    console.log("GET /api/products");
    console.log("POST /api/orders");
    console.log("POST /api/cashier/orders (staff only)");
    console.log("POST /api/orders/:orderNumber/payments");
    console.log("POST /api/auth/login");
    console.log("GET /api/auth/me");
    console.log("POST /api/auth/logout");
    console.log("GET/POST /api/admin/staff");
    console.log("PATCH /api/admin/staff/:staffId");
    console.log("GET /api/orders (staff only)");
    console.log("GET /api/orders/:orderNumber (staff only)");
    console.log("GET /api/admin/payment-records/:orderNumber (admin only)");
    console.log("--------------------------------");
  });
  server.on("close", () => erpNextExportWorker.stop());
}

module.exports = {
  createApp,
  startErpNextExportWorker,
  createKdsKongRequestGuard,
  createKdsLocalRequestGuard,
};
