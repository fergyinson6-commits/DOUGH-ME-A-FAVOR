"use strict";

const EXPECTED_INTEGRATION_USER = "dmf.integration@doughmeafavor.local";
const STANDARD_SELLING = "Standard Selling";
const EXPECTED_CURRENCY = "PHP";
const EXPECTED_UOM = "Nos";

class ErpNextServiceError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "ErpNextServiceError";
    this.code = code;
  }
}

function invalidCatalog() {
  throw new ErpNextServiceError(
    "ERPNEXT_INVALID_CATALOG",
    "ERPNext product catalog failed validation.",
  );
}

function isValidDateOnly(value) {
  if (value === null) return true;
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return false;
  }

  const parsed = new Date(`${value}T00:00:00.000Z`);

  return Number.isFinite(parsed.getTime())
    && parsed.toISOString().slice(0, 10) === value;
}

function parseSellingRate(value) {
  let rate;

  if (typeof value === "number") {
    rate = value;
  } else if (
    typeof value === "string"
    && /^\d+(?:\.\d{1,2})?$/.test(value.trim())
  ) {
    rate = Number(value);
  } else {
    invalidCatalog();
  }

  if (!Number.isFinite(rate) || rate < 0) {
    invalidCatalog();
  }

  return Number(rate.toFixed(2));
}

function createErpNextService({ getClient } = {}) {
  if (typeof getClient !== "function") {
    throw new ErpNextServiceError(
      "ERPNEXT_CLIENT_UNAVAILABLE",
      "ERPNext client is unavailable.",
    );
  }

  async function getVerifiedClient() {
    const client = getClient();

    if (!client || typeof client.getLoggedInUser !== "function") {
      throw new ErpNextServiceError(
        "ERPNEXT_CLIENT_UNAVAILABLE",
        "ERPNext client is unavailable.",
      );
    }

    const authenticatedAs = await client.getLoggedInUser();

    if (authenticatedAs !== EXPECTED_INTEGRATION_USER) {
      throw new ErpNextServiceError(
        "ERPNEXT_IDENTITY_MISMATCH",
        "ERPNext authenticated as an unexpected integration account.",
      );
    }

    return client;
  }

  async function checkConnection() {
    await getVerifiedClient();

    return Object.freeze({
      connected: true,
      authenticatedAs: EXPECTED_INTEGRATION_USER,
    });
  }

  async function getValidatedCatalog({ products, asOfDate } = {}) {
    if (
      !Array.isArray(products)
      || products.length === 0
      || !isValidDateOnly(asOfDate)
      || typeof asOfDate !== "string"
    ) {
      invalidCatalog();
    }

    const localCodes = new Set();

    for (const product of products) {
      if (
        !product
        || !Number.isSafeInteger(product.id)
        || product.id <= 0
        || typeof product.erpnext_item_code !== "string"
        || !product.erpnext_item_code.trim()
        || product.erpnext_item_code !== product.erpnext_item_code.trim()
        || typeof product.name !== "string"
        || !product.name.trim()
        || typeof product.category !== "string"
        || !product.category.trim()
      ) {
        invalidCatalog();
      }

      if (localCodes.has(product.erpnext_item_code)) {
        invalidCatalog();
      }

      localCodes.add(product.erpnext_item_code);
    }

    const client = await getVerifiedClient();

    if (
      typeof client.getItems !== "function"
      || typeof client.getSellingPrices !== "function"
    ) {
      throw new ErpNextServiceError(
        "ERPNEXT_CLIENT_UNAVAILABLE",
        "ERPNext catalog methods are unavailable.",
      );
    }

    const [items, prices] = await Promise.all([
      client.getItems(),
      client.getSellingPrices(),
    ]);

    if (!Array.isArray(items) || !Array.isArray(prices)) {
      invalidCatalog();
    }

    const itemsByCode = new Map();

    for (const item of items) {
      if (
        !item
        || typeof item.name !== "string"
        || !item.name.trim()
      ) {
        invalidCatalog();
      }

      if (itemsByCode.has(item.name)) {
        invalidCatalog();
      }

      itemsByCode.set(item.name, item);
    }

    const pricesByCode = new Map();

    for (const price of prices) {
      if (
        !price
        || typeof price.item_code !== "string"
        || !price.item_code.trim()
        || price.price_list !== STANDARD_SELLING
        || price.selling !== 1
        || price.currency !== EXPECTED_CURRENCY
        || price.uom !== EXPECTED_UOM
        || !isValidDateOnly(price.valid_from)
        || !isValidDateOnly(price.valid_upto)
      ) {
        invalidCatalog();
      }

      if (pricesByCode.has(price.item_code)) {
        invalidCatalog();
      }

      if (price.valid_from !== null && price.valid_from > asOfDate) {
        invalidCatalog();
      }

      if (price.valid_upto !== null && price.valid_upto < asOfDate) {
        invalidCatalog();
      }

      pricesByCode.set(price.item_code, price);
    }

    const validated = [];

    for (const product of products) {
      const code = product.erpnext_item_code;
      const item = itemsByCode.get(code);
      const price = pricesByCode.get(code);

      if (
        !item
        || item.item_name !== product.name
        || item.item_group !== product.category
        || item.stock_uom !== EXPECTED_UOM
        || (item.disabled !== 0 && item.disabled !== false)
        || (item.is_stock_item !== 1 && item.is_stock_item !== true)
        || !price
      ) {
        invalidCatalog();
      }

      validated.push({
        productId: product.id,
        erpnextItemCode: code,
        price: parseSellingRate(price.price_list_rate),
      });
    }

    return validated;
  }

  return Object.freeze({
    checkConnection,
    getValidatedCatalog,
  });
}

module.exports = {
  createErpNextService,
  ErpNextServiceError,
  EXPECTED_INTEGRATION_USER,
};