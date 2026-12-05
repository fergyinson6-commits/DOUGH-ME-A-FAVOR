const API_BASE_URL = (window.DMF_API_BASE_URL || 'http://127.0.0.1:3000').replace(/\/+$/, '');
const HEALTH_CHECK_INTERVAL_MS = 30_000;
const HEALTH_CHECK_TIMEOUT_MS = 4_000;
const ORDER_POLL_INTERVAL_MS = 5_000;
const ORDER_POLL_TIMEOUT_MS = 4_000;

const elements = {
  clock: document.querySelector('#systemClock'),
  backendStatusText: document.querySelector('#backendStatusText'),
  orderFeedIndicator: document.querySelector('#orderFeedIndicator'),
  orderFeedStatusText: document.querySelector('#orderFeedStatusText'),
  connectionIndicators: [
    document.querySelector('#connectionIndicator'),
    document.querySelector('#footerConnectionIndicator'),
  ],
  orderColumns: new Map(
    [...document.querySelectorAll('.order-column')].map((column) => [
      column.dataset.status,
      {
        emptyState: column.querySelector('[data-empty-state]'),
        orderList: column.querySelector('[data-order-list]'),
      },
    ]),
  ),
};

let healthCheckTimer = null;
let clockTimer = null;
let healthCheckInProgress = false;
let orderPollTimer = null;
let orderPollInProgress = false;
let orderRequestController = null;
let hasLoadedOrders = false;
const renderedColumnSnapshots = new Map();

function updateClock() {
  const now = new Date();
  elements.clock.dateTime = now.toISOString();
  elements.clock.textContent = new Intl.DateTimeFormat(undefined, {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    second: '2-digit',
  }).format(now);
}

function renderConnectionStatus(verified) {
  const stateClass = verified === true
    ? 'is-online'
    : verified === false
      ? 'is-unavailable'
      : 'is-checking';

  for (const indicator of elements.connectionIndicators) {
    indicator.classList.remove('is-online', 'is-unavailable', 'is-checking');
    indicator.classList.add(stateClass);
  }

  elements.backendStatusText.textContent = verified === true
    ? 'System Online'
    : verified === false
      ? 'Backend unavailable'
      : 'Checking backend connection…';
}

function renderOrderFeedStatus(connected) {
  const stateClass = connected === true
    ? 'is-online'
    : connected === false
      ? 'is-unavailable'
      : 'is-checking';

  if (!elements.orderFeedIndicator.classList.contains(stateClass)) {
    elements.orderFeedIndicator.classList.remove('is-online', 'is-unavailable', 'is-checking');
    elements.orderFeedIndicator.classList.add(stateClass);
  }

  const message = connected === true
    ? 'Order feed connected'
    : connected === false && hasLoadedOrders
      ? 'Order feed unavailable · showing last update'
      : connected === false
        ? 'Order feed unavailable'
        : 'Connecting to order feed…';
  if (elements.orderFeedStatusText.textContent !== message) {
    elements.orderFeedStatusText.textContent = message;
  }
}

async function checkBackendConnection() {
  if (healthCheckInProgress) return;
  healthCheckInProgress = true;

  const controller = new AbortController();
  const timeoutId = window.setTimeout(() => controller.abort(), HEALTH_CHECK_TIMEOUT_MS);

  try {
    const response = await fetch(`${API_BASE_URL}/api/health`, {
      method: 'GET',
      credentials: 'omit',
      cache: 'no-store',
      signal: controller.signal,
    });
    const payload = response.ok ? await response.json() : null;
    renderConnectionStatus(response.ok && payload?.status === 'success');
  } catch {
    renderConnectionStatus(false);
  } finally {
    window.clearTimeout(timeoutId);
    healthCheckInProgress = false;
  }
}

function normalizeKitchenOrders(payload) {
  if (
    !payload
    || payload.status !== 'success'
    || !payload.orders
    || !['payment', 'preparing', 'ready'].every((column) =>
      Array.isArray(payload.orders[column]))
  ) {
    throw new Error('The Kitchen order service returned an invalid response.');
  }

  return Object.fromEntries(['payment', 'preparing', 'ready'].map((column) => [
    column,
    payload.orders[column].map((order) => {
      if (
        !order
        || (typeof order.display_order_number !== 'string'
          && typeof order.display_order_number !== 'number')
        || typeof order.display_order_date !== 'string'
        || typeof order.order_type !== 'string'
        || !Array.isArray(order.items)
      ) {
        throw new Error('The Kitchen order service returned an invalid order.');
      }

      return {
        display_order_number: String(order.display_order_number),
        display_order_date: order.display_order_date,
        order_type: order.order_type,
        items: order.items.map((item) => {
          if (
            !item
            || typeof item.name !== 'string'
            || !Number.isSafeInteger(item.quantity)
            || item.quantity <= 0
          ) {
            throw new Error('The Kitchen order service returned an invalid item.');
          }
          return {
            name: item.name,
            variation: typeof item.variation === 'string' ? item.variation : '',
            quantity: item.quantity,
          };
        }),
      };
    }),
  ]));
}

function formatOrderType(orderType) {
  if (orderType === 'DINE_IN') return 'Dine In';
  if (orderType === 'TAKE_OUT') return 'Takeout';
  return orderType;
}

function createOrderCard(order) {
  const card = document.createElement('article');
  card.className = 'order-card';
  card.setAttribute('role', 'listitem');

  const header = document.createElement('header');
  header.className = 'order-card-header';

  const orderNumber = document.createElement('strong');
  orderNumber.className = 'order-card-number';
  orderNumber.textContent = `#${order.display_order_number}`;

  const orderType = document.createElement('span');
  orderType.className = 'order-card-type';
  orderType.textContent = formatOrderType(order.order_type);

  header.append(orderNumber, orderType);

  const items = document.createElement('ul');
  items.className = 'order-items';

  for (const item of order.items) {
    const listItem = document.createElement('li');
    listItem.className = 'order-item';

    const quantity = document.createElement('strong');
    quantity.className = 'order-item-quantity';
    quantity.textContent = `${item.quantity} ×`;

    const description = document.createElement('span');
    description.className = 'order-item-description';

    const name = document.createElement('span');
    name.className = 'order-item-name';
    name.textContent = item.name;
    description.append(name);

    if (item.variation.trim()) {
      const variation = document.createElement('small');
      variation.className = 'order-item-variation';
      variation.textContent = item.variation;
      description.append(variation);
    }

    listItem.append(quantity, description);
    items.append(listItem);
  }

  card.append(header, items);
  return card;
}

function renderOrderColumn(columnName, orders) {
  const column = elements.orderColumns.get(columnName);
  const snapshot = JSON.stringify(orders);
  if (renderedColumnSnapshots.get(columnName) === snapshot) return;

  const fragment = document.createDocumentFragment();
  for (const order of orders) {
    fragment.append(createOrderCard(order));
  }

  column.orderList.replaceChildren(fragment);
  column.orderList.hidden = orders.length === 0;
  column.emptyState.hidden = orders.length > 0;
  renderedColumnSnapshots.set(columnName, snapshot);
}

function renderKitchenOrders(orders) {
  renderOrderColumn('payment', orders.payment);
  renderOrderColumn('preparing', orders.preparing);
  renderOrderColumn('ready', orders.ready);
}

async function fetchKitchenOrders() {
  if (orderPollInProgress) return;
  orderPollInProgress = true;

  const controller = new AbortController();
  orderRequestController = controller;
  const timeoutId = window.setTimeout(() => controller.abort(), ORDER_POLL_TIMEOUT_MS);

  try {
    const response = await fetch(`${API_BASE_URL}/api/kitchen/orders`, {
      method: 'GET',
      credentials: 'omit',
      cache: 'no-store',
      signal: controller.signal,
    });
    if (!response.ok) {
      throw new Error('The Kitchen order service is unavailable.');
    }

    const orders = normalizeKitchenOrders(await response.json());
    renderKitchenOrders(orders);
    hasLoadedOrders = true;
    renderOrderFeedStatus(true);
  } catch {
    renderOrderFeedStatus(false);
  } finally {
    window.clearTimeout(timeoutId);
    if (orderRequestController === controller) orderRequestController = null;
    orderPollInProgress = false;
  }
}

function startHealthChecks() {
  renderConnectionStatus(null);
  void checkBackendConnection();
  healthCheckTimer = window.setInterval(() => {
    void checkBackendConnection();
  }, HEALTH_CHECK_INTERVAL_MS);
}

function startOrderPolling() {
  if (orderPollTimer !== null) return;
  void fetchKitchenOrders();
  orderPollTimer = window.setInterval(() => {
    void fetchKitchenOrders();
  }, ORDER_POLL_INTERVAL_MS);
}

function stopHealthChecks() {
  if (healthCheckTimer !== null) {
    window.clearInterval(healthCheckTimer);
    healthCheckTimer = null;
  }
  if (clockTimer !== null) {
    window.clearInterval(clockTimer);
    clockTimer = null;
  }
  if (orderPollTimer !== null) {
    window.clearInterval(orderPollTimer);
    orderPollTimer = null;
  }
  if (orderRequestController !== null) {
    orderRequestController.abort();
    orderRequestController = null;
  }
}

updateClock();
clockTimer = window.setInterval(updateClock, 1_000);
startHealthChecks();
renderOrderFeedStatus(null);
startOrderPolling();
window.addEventListener('pagehide', stopHealthChecks);
