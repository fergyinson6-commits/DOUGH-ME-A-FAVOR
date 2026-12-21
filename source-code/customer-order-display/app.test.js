import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { normalizeOrders } from "./app.js";

class FakeDisplayElement {
  constructor() {
    this.dataset = {};
    this.children = [];
    this.hidden = false;
    this.textContent = "";
    this.attributes = new Map();
  }

  append(...children) {
    children.forEach((child) => {
      child.parentNode = this;
      this.children.push(child);
    });
  }

  replaceChildren(...children) {
    this.children.forEach((child) => { child.parentNode = null; });
    this.children = [];
    this.append(...children);
  }

  setAttribute(name, value) {
    this.attributes.set(name, String(value));
  }
}

async function settleDisplay() {
  for (let index = 0; index < 8; index += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
}

test("normalizes the API order groups using only public order numbers", () => {
  const result = normalizeOrders({
    status: "success",
    orders: {
      preparing: ["003", "014"],
      please_collect: ["007"],
    },
    customer: { name: "must not be displayed" },
  });

  assert.deepEqual(result, {
    preparing: ["003", "014"],
    pleaseCollect: ["007"],
  });
});

test("rejects invalid order feeds and non-numeric display values", () => {
  assert.throws(
    () => normalizeOrders({ status: "error", orders: { preparing: [], please_collect: [] } }),
    /invalid response/i,
  );
  assert.throws(
    () => normalizeOrders({
      status: "success",
      orders: { preparing: ["<script>"], please_collect: [] },
    }),
    /invalid public order number/i,
  );
});

test("polling moves READY orders to PLEASE COLLECT and removes collected orders", async () => {
  const ids = [
    "orderBoard",
    "initialState",
    "initialMessage",
    "orderColumns",
    "preparingGrid",
    "preparingEmpty",
    "preparingCount",
    "collectGrid",
    "collectEmpty",
    "collectCount",
    "connectionBadge",
    "connectionLabel",
    "feedMessage",
    "liveDateTime",
    "lastUpdated",
  ];
  const elements = new Map(ids.map((id) => [`#${id}`, new FakeDisplayElement()]));
  const document = {
    querySelector: (selector) => elements.get(selector) || null,
    createElement: () => new FakeDisplayElement(),
  };
  const feeds = [
    { preparing: ["003"], please_collect: [] },
    { preparing: [], please_collect: ["003"] },
    { preparing: [], please_collect: [] },
  ];
  let feedIndex = 0;
  const intervals = [];
  let timerId = 0;
  const window = {
    DMF_API_BASE_URL: "https://localhost:8443",
    setTimeout: () => ++timerId,
    clearTimeout() {},
    setInterval(callback, intervalMs) {
      intervals.push({ callback, intervalMs });
      return ++timerId;
    },
    clearInterval() {},
    addEventListener() {},
  };
  const appPath = path.join(path.dirname(fileURLToPath(import.meta.url)), "app.js");
  const appSource = fs.readFileSync(appPath, "utf8")
    .replace("export function normalizeOrders", "function normalizeOrders");
  vm.runInNewContext(appSource, {
    AbortController,
    Date,
    document,
    fetch: async () => ({
      ok: true,
      json: async () => ({ status: "success", orders: feeds[feedIndex++] }),
    }),
    globalThis: { DMF_API_BASE_URL: window.DMF_API_BASE_URL },
    Intl,
    window,
  }, { filename: appPath });

  await settleDisplay();
  const preparingGrid = elements.get("#preparingGrid");
  const collectGrid = elements.get("#collectGrid");
  assert.deepEqual(preparingGrid.children.map((tile) => tile.dataset.orderNumber), ["003"]);
  assert.equal(collectGrid.children.length, 0);

  const poll = intervals.find(({ intervalMs }) => intervalMs === 5_000);
  poll.callback();
  await settleDisplay();
  assert.equal(preparingGrid.children.length, 0);
  assert.deepEqual(collectGrid.children.map((tile) => tile.dataset.orderNumber), ["003"]);

  poll.callback();
  await settleDisplay();
  assert.equal(preparingGrid.children.length, 0);
  assert.equal(collectGrid.children.length, 0);
  assert.equal(elements.get("#collectCount").textContent, "0");
});
