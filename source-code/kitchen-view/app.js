
const API_BASE_URL = (window.DMF_API_BASE_URL || 'http://127.0.0.1:3000').replace(/\/+$/, '');
const DIRECT_LOCAL_KDS_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);
const STATUS_WRITES_ENABLED = window.DMF_KDS_STATUS_WRITES_ENABLED === true
  || (
    window.DMF_KDS_STATUS_WRITES_ENABLED === undefined
    && window.location.port !== '8443'
    && DIRECT_LOCAL_KDS_HOSTS.has(window.location.hostname)
  );
const HEALTH_CHECK_INTERVAL_MS = 30_000;
const HEALTH_CHECK_TIMEOUT_MS = 4_000;
const ORDER_POLL_INTERVAL_MS = 5_000;
const ORDER_POLL_TIMEOUT_MS = 4_000;
const STATUS_UPDATE_TIMEOUT_MS = 8_000;
const COLUMN_STATUSES = Object.freeze({
  payment: 'PENDING',
  preparing: 'PREPARING',
  ready: 'READY',
});
const NEXT_STATUS = Object.freeze({
  PENDING: 'PREPARING',
  PREPARING: 'READY',
});

const elements = {
  display: document.querySelector('#kitchenDisplay'),
  clock: document.querySelector('#systemClock'),
  backendStatusText: document.querySelector('#backendStatusText'),
  orderFeedIndicator: document.querySelector('#orderFeedIndicator'),
  orderFeedStatusText: document.querySelector('#orderFeedStatusText'),
  notification: document.querySelector('#kitchenNotification'),
  stageButtons: [...document.querySelectorAll('[data-stage-button]')],
  orderColumns: new Map(
    [...document.querySelectorAll('.order-column')].map((column) => [
      column.dataset.status,
      {
        element: column,
        count: column.querySelector('[data-order-count]'),
        emptyState: column.querySelector('[data-empty-state]'),
        orderList: column.querySelector('[data-order-list]'),
      },
    ]),
  ),
};

let healthCheckTimer = null;
let clockTimer = null;
let elapsedTimer = null;
let healthCheckInProgress = false;
let orderPollTimer = null;
let orderPollInProgress = false;
let currentOrderPoll = Promise.resolve();
let orderRequestController = null;
let hasLoadedOrders = false;
let feedConnected = false;
let activeStage = 'payment';
let pointerDrag = null;
let suppressedOrderClick = null;
let pendingPointerClick = null;
let notificationTimer = null;
const inFlightOrderKeys = new Set();
const renderedColumnSnapshots = new Map();
let currentOrders = { payment: [], preparing: [], ready: [] };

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
  const indicator = elements.display.querySelector('#connectionIndicator');
  const stateClass = verified === true
    ? 'is-online'
    : verified === false
      ? 'is-unavailable'
      : 'is-checking';

  indicator.classList.remove('is-online', 'is-unavailable', 'is-checking');
  indicator.classList.add(stateClass);
  elements.backendStatusText.textContent = verified === true
    ? 'System Online'
    : verified === false
      ? 'Backend unavailable'
      : 'Checking backend…';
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
    const verified = response.ok && payload?.status === 'success';
    renderConnectionStatus(verified);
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
        created_at: typeof order.created_at === 'string' ? order.created_at : '',
        status: COLUMN_STATUSES[column],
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

function formatElapsedTime(createdAt) {
  const createdTime = Date.parse(createdAt);
  if (!Number.isFinite(createdTime)) return 'Time unavailable';

  const elapsedSeconds = Math.max(0, Math.floor((Date.now() - createdTime) / 1_000));
  const minutes = Math.floor(elapsedSeconds / 60);
  const seconds = elapsedSeconds % 60;
  if (minutes >= 60) {
    const hours = Math.floor(minutes / 60);
    return `${hours}h ${String(minutes % 60).padStart(2, '0')}m`;
  }
  return `${minutes}m ${String(seconds).padStart(2, '0')}s`;
}

function getOrderKey(order) {
  return `${order.display_order_date}:${order.display_order_number}`;
}

function findOrder(orderKey) {
  for (const [columnName, orders] of Object.entries(currentOrders)) {
    const order = orders.find((candidate) => getOrderKey(candidate) === orderKey);
    if (order) return { order, columnName };
  }
  return null;
}

function isAdjacentTransition(fromStatus, toStatus) {
  return typeof NEXT_STATUS[fromStatus] === 'string'
    && NEXT_STATUS[fromStatus] === toStatus;
}

function createOrderCard(order) {
  const orderKey = getOrderKey(order);
  const canTransition = STATUS_WRITES_ENABLED
    && feedConnected
    && isAdjacentTransition(order.status, NEXT_STATUS[order.status]);
  const busy = inFlightOrderKeys.has(orderKey) || !canTransition;
  const card = document.createElement('article');
  card.className = 'order-card';
  card.setAttribute('role', 'listitem');
  card.dataset.orderKey = orderKey;
  card.draggable = false;

  const grip = document.createElement('span');
  grip.className = 'order-card-grip';
  grip.dataset.dragHandle = '';
  grip.setAttribute('aria-hidden', 'true');

  const header = document.createElement('header');
  header.className = 'order-card-header';

  const orderNumber = document.createElement(canTransition ? 'button' : 'strong');
  orderNumber.className = 'order-card-number';
  orderNumber.textContent = `#${order.display_order_number}`;
  if (canTransition) {
    orderNumber.type = 'button';
    orderNumber.dataset.nextStatus = NEXT_STATUS[order.status];
    orderNumber.disabled = busy;
    orderNumber.setAttribute(
      'aria-label',
      `Advance order ${order.display_order_number} to ${NEXT_STATUS[order.status]}`,
    );
  }

  const orderType = document.createElement('span');
  orderType.className = `order-card-type service-${order.order_type.toLowerCase()}`;
  orderType.textContent = formatOrderType(order.order_type);
  header.append(orderNumber, orderType);

  const metadata = document.createElement('div');
  metadata.className = 'order-card-meta';
  const elapsed = document.createElement('time');
  elapsed.className = 'elapsed-timer';
  elapsed.dataset.createdAt = order.created_at;
  elapsed.dateTime = order.created_at;
  elapsed.textContent = formatElapsedTime(order.created_at);
  metadata.append(elapsed);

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

  card.append(grip, header, metadata, items);
  if (canTransition) {
    const action = document.createElement('button');
    action.className = 'order-action';
    action.type = 'button';
    action.dataset.nextStatus = NEXT_STATUS[order.status];
    action.disabled = busy;
    action.textContent = order.status === 'PENDING' ? 'START PREPARING' : 'MARK READY';
    action.setAttribute(
      'aria-label',
      `${action.textContent} for order ${order.display_order_number}`,
    );
    card.append(action);
  }

  return card;
}

function renderOrderColumn(columnName, orders) {
  const column = elements.orderColumns.get(columnName);
  column.count.textContent = String(orders.length);
  column.count.setAttribute('aria-label', `${orders.length} ${orders.length === 1 ? 'order' : 'orders'}`);
  const snapshot = JSON.stringify(orders.map((order) => ({
    ...order,
    busy: inFlightOrderKeys.has(getOrderKey(order)),
  })));
  if (renderedColumnSnapshots.get(columnName) === snapshot) return;
  if (pointerDrag?.card.parentNode === column.orderList) {
    pointerDrag.deferredRender = true;
    return;
  }

  const fragment = document.createDocumentFragment();
  for (const order of orders) {
    fragment.append(createOrderCard(order));
  }

  column.orderList.replaceChildren(fragment);
  column.orderList.hidden = orders.length === 0;
  column.emptyState.hidden = orders.length > 0;
  renderedColumnSnapshots.set(columnName, snapshot);
}

function renderStageSwitcher() {
  elements.display.dataset.activeStage = activeStage;
  for (const button of elements.stageButtons) {
    const selected = button.dataset.stageButton === activeStage;
    button.classList.toggle('is-active', selected);
    button.setAttribute('aria-pressed', String(selected));
  }
}

function renderKitchenOrders(orders) {
  currentOrders = orders;
  renderOrderColumn('payment', orders.payment);
  renderOrderColumn('preparing', orders.preparing);
  renderOrderColumn('ready', orders.ready);
  renderStageSwitcher();
  updateElapsedTimers();
}

function updateElapsedTimers() {
  for (const timer of document.querySelectorAll('.elapsed-timer')) {
    timer.textContent = formatElapsedTime(timer.dataset.createdAt);
  }
}

async function fetchKitchenOrders({ force = false } = {}) {
  if (orderPollInProgress) {
    if (!force) return;
    await currentOrderPoll;
    return fetchKitchenOrders({ force: true });
  }
  orderPollInProgress = true;

  const controller = new AbortController();
  orderRequestController = controller;
  const timeoutId = window.setTimeout(() => controller.abort(), ORDER_POLL_TIMEOUT_MS);
  const request = (async () => {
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
      feedConnected = true;
      renderKitchenOrders(orders);
      hasLoadedOrders = true;
      renderOrderFeedStatus(true);
    } catch {
      feedConnected = false;
      renderOrderFeedStatus(false);
      renderedColumnSnapshots.clear();
      renderKitchenOrders(currentOrders);
    } finally {
      window.clearTimeout(timeoutId);
      if (orderRequestController === controller) orderRequestController = null;
      orderPollInProgress = false;
    }
  })();
  currentOrderPoll = request;
  return request;
}

function showNotification(message, isError = false) {
  elements.notification.textContent = message;
  elements.notification.dataset.type = isError ? 'error' : 'success';
  elements.notification.hidden = false;
  if (notificationTimer !== null) window.clearTimeout(notificationTimer);
  notificationTimer = window.setTimeout(() => {
    elements.notification.hidden = true;
    notificationTimer = null;
  }, 4_000);
}

async function updateKitchenOrder(order, expectedStatus, nextStatus) {
  if (!STATUS_WRITES_ENABLED) return;

  const controller = new AbortController();
  const timeoutId = window.setTimeout(() => controller.abort(), STATUS_UPDATE_TIMEOUT_MS);
  try {
    const path = `/api/kitchen/orders/${encodeURIComponent(order.display_order_date)}`
      + `/${encodeURIComponent(order.display_order_number)}/status`;
    const response = await fetch(`${API_BASE_URL}${path}`, {
      method: 'PATCH',
      credentials: 'omit',
      cache: 'no-store',
      signal: controller.signal,
      headers: {
        'Content-Type': 'application/json',
        'X-KDS-Action': 'status-transition',
      },
      body: JSON.stringify({
        expected_status: expectedStatus,
        next_status: nextStatus,
      }),
    });

    let payload;
    try {
      payload = await response.json();
    } catch {
      throw new Error(`Kitchen status update failed (HTTP ${response.status}).`);
    }
    if (!response.ok) {
      throw new Error(
        payload?.message || `Kitchen status update failed (HTTP ${response.status}).`,
      );
    }
    if (
      payload?.status !== 'success'
      || payload.order?.display_order_date !== order.display_order_date
      || String(payload.order?.display_order_number) !== order.display_order_number
      || payload.order?.order_status !== nextStatus
    ) {
      throw new Error('The Kitchen status service returned an invalid response.');
    }
    return payload.order.order_status;
  } finally {
    window.clearTimeout(timeoutId);
  }
}

function showConfirmedOrderStatus(orderKey, nextStatus) {
  const found = findOrder(orderKey);
  if (!found) return;
  const nextColumn = Object.keys(COLUMN_STATUSES).find(
    (columnName) => COLUMN_STATUSES[columnName] === nextStatus,
  );
  if (!nextColumn) return;

  currentOrders[found.columnName] = currentOrders[found.columnName].filter(
    (order) => getOrderKey(order) !== orderKey,
  );
  currentOrders[nextColumn].push({ ...found.order, status: nextStatus });
  currentOrders[nextColumn].sort((left, right) => {
    const leftCreated = Date.parse(left.created_at);
    const rightCreated = Date.parse(right.created_at);
    if (!Number.isFinite(leftCreated) || !Number.isFinite(rightCreated)) return 0;
    return leftCreated - rightCreated;
  });
  renderedColumnSnapshots.clear();
  renderKitchenOrders(currentOrders);
}

async function performStatusTransition(orderKey, nextStatus) {
  if (!STATUS_WRITES_ENABLED) return;

  const found = findOrder(orderKey);
  if (!found || !feedConnected || inFlightOrderKeys.has(orderKey)) return;
  const { order } = found;
  if (!isAdjacentTransition(order.status, nextStatus)) return;

  inFlightOrderKeys.add(orderKey);
  renderedColumnSnapshots.clear();
  renderKitchenOrders(currentOrders);
  try {
    const confirmedStatus = await updateKitchenOrder(order, order.status, nextStatus);
    showConfirmedOrderStatus(orderKey, confirmedStatus);
    showNotification(`Order #${order.display_order_number} moved to ${nextStatus}.`);
    await fetchKitchenOrders({ force: true });
  } catch (error) {
    showNotification(error instanceof Error ? error.message : 'Kitchen status update failed.', true);
    await fetchKitchenOrders({ force: true });
  } finally {
    inFlightOrderKeys.delete(orderKey);
    renderedColumnSnapshots.clear();
    renderKitchenOrders(currentOrders);
  }
}

function handleOrderListClick(event) {
  let action = event.target.closest('button[data-next-status]');
  const clickedCard = event.target.closest('[data-order-key]');
  if (!clickedCard) return;
  if (suppressedOrderClick) {
    const suppression = suppressedOrderClick;
    suppressedOrderClick = null;
    if (clickedCard.dataset.orderKey === suppression.orderKey) return;
  }
  if (!action && pendingPointerClick
    && clickedCard.dataset.orderKey === pendingPointerClick.orderKey) {
    action = pendingPointerClick.action;
  }
  if (pendingPointerClick && clickedCard.dataset.orderKey === pendingPointerClick.orderKey) {
    pendingPointerClick = null;
  }
  if (!action) return;
  if (!STATUS_WRITES_ENABLED || !feedConnected) return;
  void performStatusTransition(clickedCard.dataset.orderKey, action.dataset.nextStatus);
}

function clearDropTargets() {
  for (const { element } of elements.orderColumns.values()) {
    element.classList.remove('is-valid-drop-target');
  }
}

function getPointerTargetStatus(event) {
  const hitTarget = typeof document.elementFromPoint === 'function'
    ? document.elementFromPoint(event.clientX, event.clientY)
    : null;
  const column = (hitTarget || event.target)?.closest('.order-column');
  if (!column) return null;
  const nextStatus = COLUMN_STATUSES[column.dataset.status];
  if (!nextStatus) return null;

  const found = findOrder(pointerDrag.orderKey);
  return found
    && found.order.status === pointerDrag.expectedStatus
    && isAdjacentTransition(pointerDrag.expectedStatus, nextStatus)
    ? nextStatus
    : null;
}

function createDragVisuals(event) {
  const drag = pointerDrag;
  if (!drag || drag.preview) return;

  const cardBounds = drag.card.getBoundingClientRect();
  const preview = drag.card.cloneNode(true);

  preview.classList.remove('is-holding', 'is-dragging');
  preview.classList.add('kds-drag-ghost');
  preview.removeAttribute('data-order-key');
  preview.setAttribute('aria-hidden', 'true');

  for (const control of preview.querySelectorAll('button')) {
    control.disabled = true;
    control.removeAttribute('data-next-status');
    control.setAttribute('tabindex', '-1');
  }

  preview.style.position = 'fixed';
  preview.style.width = `${cardBounds.width}px`;
  preview.style.left = `${event.clientX + 14}px`;
  preview.style.top = `${event.clientY + 14}px`;
  preview.style.pointerEvents = 'none';
  preview.style.zIndex = '9999';

  const placeholder = document.createElement('div');
  placeholder.className = 'kds-drop-placeholder';
  placeholder.setAttribute('aria-hidden', 'true');
  placeholder.style.height = `${cardBounds.height}px`;
  placeholder.style.width = '100%';

  if (drag.card.parentNode) {
    drag.card.parentNode.insertBefore(placeholder, drag.card.nextSibling);
  }

  document.body.append(preview);

  drag.preview = preview;
  drag.placeholder = placeholder;
}

function updateDragPreview(event) {
  const drag = pointerDrag;
  if (!drag) return;

  const found = findOrder(drag.orderKey);
  if (!found) return;

  const targetStatus = getPointerTargetStatus(event);
  drag.targetStatus = targetStatus;
  clearDropTargets();

  if (targetStatus) {
    const targetColumnName = Object.keys(COLUMN_STATUSES).find(
      (key) => COLUMN_STATUSES[key] === targetStatus,
    );
    elements.orderColumns.get(targetColumnName).element.classList.add('is-valid-drop-target');
  }

  if (!drag.preview) {
    createDragVisuals(event);
  }

  if (drag.preview) {
    drag.preview.style.left = `${event.clientX + 14}px`;
    drag.preview.style.top = `${event.clientY + 14}px`;

    const previewStage = targetStatus || NEXT_STATUS[drag.expectedStatus];
    drag.preview.dataset.stage = previewStage.toLowerCase();
    drag.preview.dataset.validDrop = String(Boolean(targetStatus));
  }

  if (drag.card.parentNode) {
    drag.card.classList.add('is-dragging');
  }
}

function finishPointerDrag() {
  const drag = pointerDrag;
  if (!drag) return;

  drag.card.classList.remove('is-holding', 'is-dragging');
  drag.preview?.remove();
  drag.placeholder?.remove();

  if (drag.hasPointerCapture && typeof drag.card.releasePointerCapture === 'function') {
    try {
      drag.card.releasePointerCapture(drag.pointerId);
    } catch {
      // The browser may already have released capture after pointerup or cancellation.
    }
  }

  pointerDrag = null;
  clearDropTargets();

  if (drag.deferredRender) {
    renderKitchenOrders(currentOrders);
  }
}

function handlePointerDown(event) {
  if (!STATUS_WRITES_ENABLED || !feedConnected || pointerDrag) return;
  if (event.isPrimary === false || (event.button !== undefined && event.button !== 0)) return;

  const card = event.target.closest('[data-order-key]');
  if (!card) return;

  const found = findOrder(card.dataset.orderKey);
  if (
    !found
    || !isAdjacentTransition(found.order.status, NEXT_STATUS[found.order.status])
    || inFlightOrderKeys.has(card.dataset.orderKey)
  ) return;

  let hasPointerCapture = false;
  if (typeof card.setPointerCapture === 'function') {
    try {
      card.setPointerCapture(event.pointerId);
      hasPointerCapture = true;
    } catch {
      // Continue with the window-level pointer handlers when capture is unavailable.
    }
  }

  pointerDrag = {
    pointerId: event.pointerId,
    orderKey: card.dataset.orderKey,
    expectedStatus: found.order.status,
    card,
    action: event.target.closest('button[data-next-status]'),
    hasPointerCapture,
    startX: event.clientX,
    startY: event.clientY,
    isDragging: false,
    targetStatus: null,
    preview: null,
    placeholder: null,
    deferredRender: false,
  };

  card.classList.add('is-holding');
}

function handlePointerMove(event) {
  if (!pointerDrag || event.pointerId !== pointerDrag.pointerId) return;

  const distance = Math.hypot(
    event.clientX - pointerDrag.startX,
    event.clientY - pointerDrag.startY,
  );
  if (!pointerDrag.isDragging && distance < 8) return;

  pointerDrag.isDragging = true;
  pointerDrag.card.classList.remove('is-holding');
  pointerDrag.card.classList.add('is-dragging');
  event.preventDefault();
  updateDragPreview(event);
}

function handlePointerUp(event) {
  if (!pointerDrag || event.pointerId !== pointerDrag.pointerId) return;

  if (pointerDrag.isDragging) {
    const suppression = { orderKey: pointerDrag.orderKey };
    suppressedOrderClick = suppression;
    Promise.resolve().then(() => {
      if (suppressedOrderClick === suppression) suppressedOrderClick = null;
    });

    updateDragPreview(event);

    if (pointerDrag.targetStatus) {
      void performStatusTransition(pointerDrag.orderKey, pointerDrag.targetStatus);
    }
  } else if (pointerDrag.action) {
    const pendingClick = {
      orderKey: pointerDrag.orderKey,
      action: pointerDrag.action,
    };
    pendingPointerClick = pendingClick;
    Promise.resolve().then(() => {
      if (pendingPointerClick === pendingClick) pendingPointerClick = null;
    });
  }

  finishPointerDrag();
}

function handlePointerCancel(event) {
  if (!pointerDrag || event.pointerId !== pointerDrag.pointerId) return;
  finishPointerDrag();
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

function stopTimers() {
  if (healthCheckTimer !== null) {
    window.clearInterval(healthCheckTimer);
    healthCheckTimer = null;
  }
  if (clockTimer !== null) {
    window.clearInterval(clockTimer);
    clockTimer = null;
  }
  if (elapsedTimer !== null) {
    window.clearInterval(elapsedTimer);
    elapsedTimer = null;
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

for (const { orderList } of elements.orderColumns.values()) {
  orderList.addEventListener('click', handleOrderListClick);
  orderList.addEventListener('pointerdown', handlePointerDown);
}

window.addEventListener('pointermove', handlePointerMove);
window.addEventListener('pointerup', handlePointerUp);
window.addEventListener('pointercancel', handlePointerCancel);

for (const button of elements.stageButtons) {
  button.addEventListener('click', () => {
    activeStage = button.dataset.stageButton;
    renderStageSwitcher();
  });
}

window.addEventListener('pagehide', () => {
  stopTimers();
});

renderStageSwitcher();
renderOrderFeedStatus(null);
updateClock();
clockTimer = window.setInterval(updateClock, 1_000);
elapsedTimer = window.setInterval(updateElapsedTimers, 15_000);
startHealthChecks();
startOrderPolling();
