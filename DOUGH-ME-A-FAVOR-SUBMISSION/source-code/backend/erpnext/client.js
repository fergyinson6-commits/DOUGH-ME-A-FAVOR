"use strict";

const LOGGED_IN_USER_PATH = "/api/method/frappe.auth.get_logged_user";
const DEFAULT_TIMEOUT_MS = 8000;

class ErpNextClientError extends Error {
  constructor(code, message, httpStatus) {
    super(message);
    this.name = "ErpNextClientError";
    this.code = code;
    if (httpStatus !== undefined) this.httpStatus = httpStatus;
  }
}

function createErpNextClient({
  env = process.env,
  fetchImpl = globalThis.fetch,
  timeoutMs = DEFAULT_TIMEOUT_MS,
} = {}) {
  const baseUrlValue = env.ERPNEXT_BASE_URL?.trim();
  const apiKey = env.ERPNEXT_API_KEY?.trim();
  const apiSecret = env.ERPNEXT_API_SECRET?.trim();

  if (!baseUrlValue || !apiKey || !apiSecret) {
    throw new ErpNextClientError(
      "ERPNEXT_NOT_CONFIGURED",
      "ERPNext connection is not configured.",
    );
  }

  let baseUrl;

  try {
    const parsedUrl = new URL(baseUrlValue);

    if (
      parsedUrl.protocol !== "https:"
      || parsedUrl.username
      || parsedUrl.password
      || parsedUrl.search
      || parsedUrl.hash
    ) {
      throw new Error("Invalid ERPNext URL.");
    }

    baseUrl = parsedUrl.toString().replace(/\/+$/, "");
  } catch {
    throw new ErpNextClientError(
      "ERPNEXT_INVALID_URL",
      "ERPNext base URL is invalid.",
    );
  }

  if (typeof fetchImpl !== "function") {
    throw new ErpNextClientError(
      "ERPNEXT_FETCH_UNAVAILABLE",
      "Native fetch is unavailable.",
    );
  }

  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 30000) {
    throw new ErpNextClientError(
      "ERPNEXT_INVALID_TIMEOUT",
      "ERPNext request timeout is invalid.",
    );
  }

  async function getLoggedInUser() {
    let response;

    try {
      response = await fetchImpl(
        `${baseUrl}${LOGGED_IN_USER_PATH}`,
        {
          method: "GET",
          headers: {
            Authorization: `token ${apiKey}:${apiSecret}`,
            Accept: "application/json",
          },
          signal: AbortSignal.timeout(timeoutMs),
          redirect: "error",
        },
      );
    } catch (error) {
      const timedOut =
        error?.name === "TimeoutError" || error?.name === "AbortError";

      throw new ErpNextClientError(
        timedOut ? "ERPNEXT_TIMEOUT" : "ERPNEXT_UNREACHABLE",
        timedOut
          ? "ERPNext request timed out."
          : "Unable to reach ERPNext.",
      );
    }

    if (!response.ok) {
      throw new ErpNextClientError(
        "ERPNEXT_HTTP_ERROR",
        "ERPNext rejected the API request.",
        response.status,
      );
    }

    let payload;

    try {
      payload = await response.json();
    } catch {
      throw new ErpNextClientError(
        "ERPNEXT_INVALID_RESPONSE",
        "ERPNext returned an invalid response.",
      );
    }

    if (typeof payload?.message !== "string" || !payload.message.trim()) {
      throw new ErpNextClientError(
        "ERPNEXT_INVALID_RESPONSE",
        "ERPNext returned an unexpected response.",
      );
    }

    return payload.message.trim();
  }

  async function getResourceList(resourcePath, fields, filters) {
    const url = new URL(`${baseUrl}${resourcePath}`);

    url.searchParams.set("fields", JSON.stringify(fields));
    url.searchParams.set("limit_page_length", "500");

    if (filters) {
      url.searchParams.set("filters", JSON.stringify(filters));
    }

    let response;

    try {
      response = await fetchImpl(url.toString(), {
        method: "GET",
        headers: {
          Authorization: `token ${apiKey}:${apiSecret}`,
          Accept: "application/json",
        },
        signal: AbortSignal.timeout(timeoutMs),
        redirect: "error",
      });
    } catch (error) {
      const timedOut =
        error?.name === "TimeoutError" || error?.name === "AbortError";

      throw new ErpNextClientError(
        timedOut ? "ERPNEXT_TIMEOUT" : "ERPNEXT_UNREACHABLE",
        timedOut
          ? "ERPNext request timed out."
          : "Unable to reach ERPNext.",
      );
    }

    if (!response.ok) {
      throw new ErpNextClientError(
        "ERPNEXT_HTTP_ERROR",
        "ERPNext rejected the API request.",
        response.status,
      );
    }

    let payload;

    try {
      payload = await response.json();
    } catch {
      throw new ErpNextClientError(
        "ERPNEXT_INVALID_RESPONSE",
        "ERPNext returned an invalid response.",
      );
    }

    if (!Array.isArray(payload?.data)) {
      throw new ErpNextClientError(
        "ERPNEXT_INVALID_RESPONSE",
        "ERPNext returned an unexpected response.",
      );
    }

    return payload.data;
  }

  async function postJson(resourcePath, body, responseKey) {
    let response;

    try {
      response = await fetchImpl(`${baseUrl}${resourcePath}`, {
        method: "POST",
        headers: {
          Authorization: `token ${apiKey}:${apiSecret}`,
          Accept: "application/json",
          "Content-Type": "application/json",
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
        redirect: "error",
      });
    } catch (error) {
      const timedOut =
        error?.name === "TimeoutError" || error?.name === "AbortError";

      throw new ErpNextClientError(
        timedOut ? "ERPNEXT_TIMEOUT" : "ERPNEXT_UNREACHABLE",
        timedOut
          ? "ERPNext request timed out."
          : "Unable to reach ERPNext.",
      );
    }

    if (!response.ok) {
      throw new ErpNextClientError(
        "ERPNEXT_HTTP_ERROR",
        "ERPNext rejected the API request.",
        response.status,
      );
    }

    let payload;

    try {
      payload = await response.json();
    } catch {
      throw new ErpNextClientError(
        "ERPNEXT_INVALID_RESPONSE",
        "ERPNext returned an invalid response.",
      );
    }

    const result = payload?.[responseKey];

    if (!result || typeof result !== "object" || Array.isArray(result)) {
      throw new ErpNextClientError(
        "ERPNEXT_INVALID_RESPONSE",
        "ERPNext returned an unexpected response.",
      );
    }

    return result;
  }

  async function findPosInvoiceByDmfOrderNumber(orderNumber) {
    if (typeof orderNumber !== "string" || !orderNumber.trim()) {
      throw new ErpNextClientError(
        "ERPNEXT_INVALID_REQUEST",
        "DMF order number is invalid.",
      );
    }

    return getResourceList(
      "/api/resource/Sales%20Invoice",
      ["name", "docstatus", "dmf_order_number"],
      [["Sales Invoice", "dmf_order_number", "=", orderNumber.trim()]],
    );
  }

  async function getPosInvoice(name) {
    if (typeof name !== "string" || !name.trim()) {
      throw new ErpNextClientError(
        "ERPNEXT_INVALID_REQUEST",
        "POS Invoice ID is invalid.",
      );
    }

    let response;

    try {
      response = await fetchImpl(
        `${baseUrl}/api/resource/Sales%20Invoice/${encodeURIComponent(name.trim())}`,
        {
          method: "GET",
          headers: {
            Authorization: `token ${apiKey}:${apiSecret}`,
            Accept: "application/json",
          },
          signal: AbortSignal.timeout(timeoutMs),
          redirect: "error",
        },
      );
    } catch (error) {
      const timedOut =
        error?.name === "TimeoutError" || error?.name === "AbortError";

      throw new ErpNextClientError(
        timedOut ? "ERPNEXT_TIMEOUT" : "ERPNEXT_UNREACHABLE",
        timedOut
          ? "ERPNext request timed out."
          : "Unable to reach ERPNext.",
      );
    }

    if (!response.ok) {
      throw new ErpNextClientError(
        "ERPNEXT_HTTP_ERROR",
        "ERPNext rejected the API request.",
        response.status,
      );
    }

    let payload;

    try {
      payload = await response.json();
    } catch {
      throw new ErpNextClientError(
        "ERPNEXT_INVALID_RESPONSE",
        "ERPNext returned an invalid response.",
      );
    }

    if (!payload?.data || typeof payload.data !== "object" || Array.isArray(payload.data)) {
      throw new ErpNextClientError(
        "ERPNEXT_INVALID_RESPONSE",
        "ERPNext returned an unexpected response.",
      );
    }

    return payload.data;
  }
  async function createPosInvoice(invoice) {
    if (
      !invoice
      || invoice.doctype !== "Sales Invoice"
      || !Array.isArray(invoice.items)
      || invoice.items.length === 0
      || !Array.isArray(invoice.payments)
      || invoice.payments.length === 0
    ) {
      throw new ErpNextClientError(
        "ERPNEXT_INVALID_REQUEST",
        "POS Invoice payload is invalid.",
      );
    }

    const result = await postJson(
      "/api/resource/Sales%20Invoice",
      invoice,
      "data",
    );

    if (typeof result.name !== "string" || !result.name.trim()) {
      throw new ErpNextClientError(
        "ERPNEXT_INVALID_RESPONSE",
        "ERPNext did not return a POS Invoice ID.",
      );
    }

    return result;
  }

  async function submitPosInvoice(invoice) {
    if (
      !invoice
      || invoice.doctype !== "Sales Invoice"
      || typeof invoice.name !== "string"
      || !invoice.name.trim()
      || invoice.docstatus !== 0
    ) {
      throw new ErpNextClientError(
        "ERPNEXT_INVALID_REQUEST",
        "Draft POS Invoice is required for submission.",
      );
    }

    return postJson(
      "/api/method/frappe.client.submit",
      { doc: JSON.stringify(invoice) },
      "message",
    );
  }
  async function getItems() {
    return getResourceList("/api/resource/Item", [
      "name",
      "item_name",
      "item_group",
      "stock_uom",
      "is_stock_item",
      "disabled",
    ]);
  }

  async function getSellingPrices() {
    return getResourceList(
      "/api/resource/Item%20Price",
      [
        "name",
        "item_code",
        "price_list",
        "price_list_rate",
        "currency",
        "uom",
        "selling",
        "valid_from",
        "valid_upto",
      ],
      [
        ["Item Price", "selling", "=", 1],
        ["Item Price", "price_list", "=", "Standard Selling"],
      ],
    );
  }
  return Object.freeze({
    getLoggedInUser,
    getItems,
    getSellingPrices,
    getResourceList,
    findPosInvoiceByDmfOrderNumber,
    getPosInvoice,
    createPosInvoice,
    submitPosInvoice,
  });
}

module.exports = {
  createErpNextClient,
  ErpNextClientError,
};
