"use strict";

const assert = require("node:assert/strict");
const { test } = require("node:test");
const {
  createErpNextClient,
  ErpNextClientError,
} = require("./client");

const TEST_ENV = {
  ERPNEXT_BASE_URL: "https://erp.example.test",
  ERPNEXT_API_KEY: "test-api-key",
  ERPNEXT_API_SECRET: "test-api-secret",
};

function createResponse(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

test("retrieves ERPNext Items through authenticated read-only GET", async () => {
  const expected = [{
    name: "CHEESE-PIZZA-SLICE",
    item_name: "Cheese Pizza (Slice)",
    item_group: "Pizza",
    stock_uom: "Nos",
    is_stock_item: 1,
    disabled: 0,
  }];

  let capturedUrl;
  let capturedOptions;

  const client = createErpNextClient({
    env: TEST_ENV,
    fetchImpl: async (url, options) => {
      capturedUrl = url;
      capturedOptions = options;
      return createResponse({ data: expected });
    },
  });

  const result = await client.getItems();

  assert.deepEqual(result, expected);

  const url = new URL(capturedUrl);

  assert.equal(url.pathname, "/api/resource/Item");
  assert.equal(capturedOptions.method, "GET");
  assert.equal(capturedOptions.redirect, "error");
  assert.equal(
    capturedOptions.headers.Authorization,
    "token test-api-key:test-api-secret",
  );

  assert.deepEqual(
    JSON.parse(url.searchParams.get("fields")),
    [
      "name",
      "item_name",
      "item_group",
      "stock_uom",
      "is_stock_item",
      "disabled",
    ],
  );

  assert.equal(url.searchParams.get("limit_page_length"), "500");
});

test("retrieves Standard Selling Item Prices through authenticated GET", async () => {
  const expected = [{
    name: "price-record-1",
    item_code: "CHEESE-PIZZA-SLICE",
    price_list: "Standard Selling",
    price_list_rate: 59,
    currency: "PHP",
    uom: "Nos",
    selling: 1,
    valid_from: "2026-12-14",
    valid_upto: null,
  }];

  let capturedUrl;
  let capturedOptions;

  const client = createErpNextClient({
    env: TEST_ENV,
    fetchImpl: async (url, options) => {
      capturedUrl = url;
      capturedOptions = options;
      return createResponse({ data: expected });
    },
  });

  const result = await client.getSellingPrices();

  assert.deepEqual(result, expected);

  const url = new URL(capturedUrl);

  assert.equal(url.pathname, "/api/resource/Item%20Price");
  assert.equal(capturedOptions.method, "GET");
  assert.equal(capturedOptions.redirect, "error");

  const filters = JSON.parse(url.searchParams.get("filters"));

  assert.ok(filters.some(
    (filter) =>
      filter[0] === "Item Price"
      && filter[1] === "selling"
      && filter[2] === "="
      && filter[3] === 1,
  ));

  assert.ok(filters.some(
    (filter) =>
      filter[0] === "Item Price"
      && filter[1] === "price_list"
      && filter[2] === "="
      && filter[3] === "Standard Selling",
  ));

  assert.equal(url.searchParams.get("limit_page_length"), "500");
});

test("rejects malformed ERPNext Item catalog responses", async () => {
  const client = createErpNextClient({
    env: TEST_ENV,
    fetchImpl: async () => createResponse({
      data: { unexpected: true },
    }),
  });

  await assert.rejects(
    client.getItems(),
    (error) => error.code === "ERPNEXT_INVALID_RESPONSE",
  );
});

test("sanitizes ERPNext Item Price permission errors", async () => {
  const client = createErpNextClient({
    env: TEST_ENV,
    fetchImpl: async () => createResponse(
      { exc_type: "PermissionError", message: "Sensitive server details" },
      403,
    ),
  });

  await assert.rejects(
    client.getSellingPrices(),
    (error) => {
      assert.ok(error instanceof ErpNextClientError);
      assert.equal(error.code, "ERPNEXT_HTTP_ERROR");
      assert.equal(error.httpStatus, 403);
      assert.equal(
        error.message.includes("Sensitive server details"),
        false,
      );
      return true;
    },
  );
});