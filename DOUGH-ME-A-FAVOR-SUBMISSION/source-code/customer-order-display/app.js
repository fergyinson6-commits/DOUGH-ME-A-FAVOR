const API_BASE_URL = (globalThis.DMF_API_BASE_URL || "http://127.0.0.1:3000").replace(/\/+$/, "");
const ORDERS_URL = `${API_BASE_URL}/api/customer-order-display/orders`;
const POLL_INTERVAL_MS = 5_000;
const REQUEST_TIMEOUT_MS = 4_000;

export function normalizeOrders(payload) {
  if (
    !payload
    || payload.status !== "success"
    || !payload.orders
    || !Array.isArray(payload.orders.preparing)
    || !Array.isArray(payload.orders.please_collect)
  ) {
    throw new Error("The order service returned an invalid response.");
  }

  const normalizeNumbers = (numbers) => numbers.map((number) => {
    if (typeof number !== "string" || !/^\d+$/.test(number)) {
      throw new Error("The order service returned an invalid public order number.");
    }
    return number;
  });

  return {
    preparing: normalizeNumbers(payload.orders.preparing),
    pleaseCollect: normalizeNumbers(payload.orders.please_collect),
  };
}

function arraysEqual(left, right) {
  return left.length === right.length
    && left.every((value, index) => value === right[index]);
}

function createOrderTile(orderNumber, isReady) {
  const tile = document.createElement("article");
  tile.className = isReady ? "order-tile ready-tile" : "order-tile";
  tile.dataset.orderNumber = orderNumber;
  tile.setAttribute("role", "listitem");

  const number = document.createElement("span");
  number.className = "tile-number";
  number.textContent = orderNumber;
  tile.append(number);

  if (isReady) {
    const label = document.createElement("span");
    label.className = "tile-label";
    label.textContent = "Ready";
    tile.append(label);
  }

  return tile;
}

function renderColumn(grid, emptyState, count, numbers, isReady) {
  count.textContent = String(numbers.length);

  if (numbers.length === 0) {
    grid.replaceChildren();
    grid.hidden = true;
    emptyState.hidden = false;
    return;
  }

  emptyState.hidden = true;
  grid.hidden = false;

  const currentNumbers = [...grid.children].map((tile) => tile.dataset.orderNumber);
  if (arraysEqual(currentNumbers, numbers)) return;

  const existingTiles = new Map(
    [...grid.children].map((tile) => [tile.dataset.orderNumber, tile]),
  );
  const nextTiles = numbers.map((number) => (
    existingTiles.get(number) || createOrderTile(number, isReady)
  ));
  grid.replaceChildren(...nextTiles);
}

function startDisplay() {
  const elements = {
    board: document.querySelector("#orderBoard"),
    initialState: document.querySelector("#initialState"),
    initialMessage: document.querySelector("#initialMessage"),
    orderColumns: document.querySelector("#orderColumns"),
    preparingGrid: document.querySelector("#preparingGrid"),
    preparingEmpty: document.querySelector("#preparingEmpty"),
    preparingCount: document.querySelector("#preparingCount"),
    collectGrid: document.querySelector("#collectGrid"),
    collectEmpty: document.querySelector("#collectEmpty"),
    collectCount: document.querySelector("#collectCount"),
    connectionBadge: document.querySelector("#connectionBadge"),
    connectionLabel: document.querySelector("#connectionLabel"),
    feedMessage: document.querySelector("#feedMessage"),
    liveDateTime: document.querySelector("#liveDateTime"),
    lastUpdated: document.querySelector("#lastUpdated"),
  };

  if (Object.values(elements).some((element) => !element)) {
    throw new Error("The Customer Order Display page is missing required elements.");
  }

  let hasLoadedOrders = false;
  let requestInProgress = false;
  let activeController = null;
  let pollTimer = null;
  let clockTimer = null;
  let pageIsLeaving = false;

  function updateClock() {
    const now = new Date();
    elements.liveDateTime.dateTime = now.toISOString();
    elements.liveDateTime.textContent = new Intl.DateTimeFormat(undefined, {
      weekday: "short",
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
      second: "2-digit",
    }).format(now);
  }

  function setConnectionState(state) {
    const messages = {
      checking: ["CONNECTING", "Connecting to the order feed…"],
      online: ["SYSTEM ONLINE", "Live order feed connected."],
      offline: hasLoadedOrders
        ? ["CONNECTION LOST", "Connection lost. Showing the last successful update."]
        : ["CONNECTION LOST", "Unable to reach the order service. Retrying automatically."],
    };
    const [label, message] = messages[state];
    elements.connectionBadge.dataset.state = state;
    elements.connectionLabel.textContent = label;
    elements.feedMessage.textContent = message;
  }

  function showOrders(orders) {
    elements.initialState.hidden = true;
    elements.orderColumns.hidden = false;
    elements.board.setAttribute("aria-busy", "false");
    renderColumn(
      elements.preparingGrid,
      elements.preparingEmpty,
      elements.preparingCount,
      orders.preparing,
      false,
    );
    renderColumn(
      elements.collectGrid,
      elements.collectEmpty,
      elements.collectCount,
      orders.pleaseCollect,
      true,
    );
  }

  async function refreshOrders() {
    if (requestInProgress || pageIsLeaving) return;
    requestInProgress = true;

    const controller = new AbortController();
    activeController = controller;
    const timeout = window.setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

    try {
      const response = await fetch(ORDERS_URL, {
        method: "GET",
        credentials: "omit",
        cache: "no-store",
        headers: { Accept: "application/json" },
        signal: controller.signal,
      });
      if (!response.ok) {
        throw new Error(`The order service returned HTTP ${response.status}.`);
      }

      const orders = normalizeOrders(await response.json());
      showOrders(orders);
      hasLoadedOrders = true;
      setConnectionState("online");

      const now = new Date();
      elements.lastUpdated.dateTime = now.toISOString();
      elements.lastUpdated.textContent = new Intl.DateTimeFormat(undefined, {
        hour: "numeric",
        minute: "2-digit",
        second: "2-digit",
      }).format(now);
    } catch (error) {
      if (!pageIsLeaving) {
        console.error("Customer Order Display refresh failed:", error);
        setConnectionState("offline");
        if (!hasLoadedOrders) {
          elements.initialMessage.textContent = "Waiting for the order service…";
          elements.board.setAttribute("aria-busy", "true");
        }
      }
    } finally {
      window.clearTimeout(timeout);
      if (activeController === controller) activeController = null;
      requestInProgress = false;
    }
  }

  function stopDisplay() {
    pageIsLeaving = true;
    if (pollTimer !== null) window.clearInterval(pollTimer);
    if (clockTimer !== null) window.clearInterval(clockTimer);
    if (activeController !== null) activeController.abort();
  }

  updateClock();
  setConnectionState("checking");
  void refreshOrders();
  pollTimer = window.setInterval(() => void refreshOrders(), POLL_INTERVAL_MS);
  clockTimer = window.setInterval(updateClock, 1_000);
  window.addEventListener("pagehide", stopDisplay, { once: true });
}

if (typeof document !== "undefined") {
  startDisplay();
}
