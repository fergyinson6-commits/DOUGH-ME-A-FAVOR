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

test("rejects missing ERPNext credentials", () => {
  assert.throws(
    () => createErpNextClient({ env: {} }),
    (error) => error.code === "ERPNEXT_NOT_CONFIGURED",
  );
});

test("rejects a non-HTTPS ERPNext URL", () => {
  assert.throws(
    () => createErpNextClient({
      env: { ...TEST_ENV, ERPNEXT_BASE_URL: "http://erp.example.test" },
    }),
    (error) => error.code === "ERPNEXT_INVALID_URL",
  );
});

test("rejects URL credentials, query strings, and fragments", () => {
  for (const url of [
    "https://user:password@erp.example.test",
    "https://erp.example.test?token=test",
    "https://erp.example.test#fragment",
  ]) {
    assert.throws(
      () => createErpNextClient({
        env: { ...TEST_ENV, ERPNEXT_BASE_URL: url },
      }),
      (error) => error.code === "ERPNEXT_INVALID_URL",
    );
  }
});

test("rejects an unavailable fetch implementation", () => {
  assert.throws(
    () => createErpNextClient({
      env: TEST_ENV,
      fetchImpl: null,
    }),
    (error) => error.code === "ERPNEXT_FETCH_UNAVAILABLE",
  );
});

test("rejects an invalid timeout", () => {
  assert.throws(
    () => createErpNextClient({
      env: TEST_ENV,
      timeoutMs: 0,
    }),
    (error) => error.code === "ERPNEXT_INVALID_TIMEOUT",
  );
});

test("sends an authenticated read-only GET request and returns the user", async () => {
  let capturedUrl;
  let capturedOptions;

  const client = createErpNextClient({
    env: {
      ...TEST_ENV,
      ERPNEXT_BASE_URL: "https://erp.example.test/",
    },
    fetchImpl: async (url, options) => {
      capturedUrl = url;
      capturedOptions = options;
      return createResponse({
        message: "dmf.integration@doughmeafavor.local",
      });
    },
  });

  const user = await client.getLoggedInUser();

  assert.equal(user, "dmf.integration@doughmeafavor.local");
  assert.equal(
    capturedUrl,
    "https://erp.example.test/api/method/frappe.auth.get_logged_user",
  );
  assert.equal(capturedOptions.method, "GET");
  assert.equal(
    capturedOptions.headers.Authorization,
    "token test-api-key:test-api-secret",
  );
  assert.equal(capturedOptions.headers.Accept, "application/json");
  assert.equal(capturedOptions.redirect, "error");
  assert.ok(capturedOptions.signal instanceof AbortSignal);
  assert.equal(capturedOptions.signal.aborted, false);
});

test("sanitizes ERPNext HTTP errors", async () => {
  const client = createErpNextClient({
    env: TEST_ENV,
    fetchImpl: async () => createResponse(
      { message: "Internal server details" },
      403,
    ),
  });

  await assert.rejects(
    client.getLoggedInUser(),
    (error) => {
      assert.ok(error instanceof ErpNextClientError);
      assert.equal(error.code, "ERPNEXT_HTTP_ERROR");
      assert.equal(error.httpStatus, 403);
      assert.equal(error.message, "ERPNext rejected the API request.");
      assert.equal(error.message.includes("Internal server details"), false);
      return true;
    },
  );
});

test("sanitizes network errors", async () => {
  const client = createErpNextClient({
    env: TEST_ENV,
    fetchImpl: async () => {
      throw new Error("Sensitive connection details");
    },
  });

  await assert.rejects(
    client.getLoggedInUser(),
    (error) => {
      assert.equal(error.code, "ERPNEXT_UNREACHABLE");
      assert.equal(error.message, "Unable to reach ERPNext.");
      assert.equal(
        error.message.includes("Sensitive connection details"),
        false,
      );
      return true;
    },
  );
});

test("reports request timeouts safely", async () => {
  const client = createErpNextClient({
    env: TEST_ENV,
    fetchImpl: async () => {
      const error = new Error("Request timeout");
      error.name = "TimeoutError";
      throw error;
    },
  });

  await assert.rejects(
    client.getLoggedInUser(),
    (error) => {
      assert.equal(error.code, "ERPNEXT_TIMEOUT");
      assert.equal(error.message, "ERPNext request timed out.");
      return true;
    },
  );
});

test("rejects invalid JSON responses", async () => {
  const client = createErpNextClient({
    env: TEST_ENV,
    fetchImpl: async () => new Response("not-json", { status: 200 }),
  });

  await assert.rejects(
    client.getLoggedInUser(),
    (error) => error.code === "ERPNEXT_INVALID_RESPONSE",
  );
});

test("rejects responses without a valid message", async () => {
  const client = createErpNextClient({
    env: TEST_ENV,
    fetchImpl: async () => createResponse({ message: null }),
  });

  await assert.rejects(
    client.getLoggedInUser(),
    (error) => error.code === "ERPNEXT_INVALID_RESPONSE",
  );
});

test("reads Bin records using authenticated GET only", async () => {
  let capturedUrl;
  let capturedOptions;

  const client = createErpNextClient({
    env: TEST_ENV,
    fetchImpl: async (url, options) => {
      capturedUrl = new URL(url);
      capturedOptions = options;
      return createResponse({
        data: [{
          item_code: "CHEESE-PIZZA-SLICE",
          warehouse: "Stores - DMF",
          actual_qty: 10,
          projected_qty: 10,
        }],
      });
    },
  });

  const records = await client.getResourceList("/api/resource/Bin", [
    "item_code",
    "warehouse",
    "actual_qty",
    "projected_qty",
  ]);

  assert.equal(records.length, 1);
  assert.equal(records[0].actual_qty, 10);
  assert.equal(capturedUrl.pathname, "/api/resource/Bin");
  assert.equal(capturedUrl.searchParams.get("limit_page_length"), "500");
  assert.deepEqual(
    JSON.parse(capturedUrl.searchParams.get("fields")),
    ["item_code", "warehouse", "actual_qty", "projected_qty"],
  );
  assert.equal(capturedOptions.method, "GET");
  assert.equal(
    capturedOptions.headers.Authorization,
    "token test-api-key:test-api-secret",
  );
  assert.equal(capturedOptions.redirect, "error");
});

test("reads Stock Ledger Entry records using authenticated GET only", async () => {
  let capturedUrl;
  let capturedOptions;

  const client = createErpNextClient({
    env: TEST_ENV,
    fetchImpl: async (url, options) => {
      capturedUrl = new URL(url);
      capturedOptions = options;
      return createResponse({
        data: [{
          item_code: "CHEESE-PIZZA-SLICE",
          warehouse: "Stores - DMF",
          actual_qty: 5,
          posting_date: "2026-12-17",
          voucher_type: "Stock Entry",
        }],
      });
    },
  });

  const records = await client.getResourceList(
    "/api/resource/Stock Ledger Entry",
    [
      "item_code",
      "warehouse",
      "actual_qty",
      "posting_date",
      "voucher_type",
    ],
  );

  assert.equal(records.length, 1);
  assert.equal(records[0].voucher_type, "Stock Entry");
  assert.equal(
    capturedUrl.pathname,
    "/api/resource/Stock%20Ledger%20Entry",
  );
  assert.equal(capturedUrl.searchParams.get("limit_page_length"), "500");
  assert.equal(capturedOptions.method, "GET");
  assert.equal(
    capturedOptions.headers.Authorization,
    "token test-api-key:test-api-secret",
  );
  assert.equal(capturedOptions.redirect, "error");
});
