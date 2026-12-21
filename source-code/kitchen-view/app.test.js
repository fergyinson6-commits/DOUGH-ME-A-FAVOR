
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');

class FakeClassList {
  constructor(element) {
    this.element = element;
    this.values = new Set();
  }

  add(...names) {
    names.forEach((name) => this.values.add(name));
  }

  remove(...names) {
    names.forEach((name) => this.values.delete(name));
  }

  contains(name) {
    return this.values.has(name);
  }

  toggle(name, force) {
    const shouldAdd = force === undefined ? !this.contains(name) : force;
    if (shouldAdd) this.add(name);
    else this.remove(name);
    return shouldAdd;
  }

  setFromString(value) {
    this.values = new Set(String(value).split(/\s+/).filter(Boolean));
  }

  toString() {
    return [...this.values].join(' ');
  }
}

class FakeElement {
  constructor(tagName = 'div', className = '') {
    this.tagName = tagName.toUpperCase();
    this.dataset = {};
    this.attributes = new Map();
    this.children = [];
    this.parentNode = null;
    this.hidden = false;
    this.disabled = false;
    this.draggable = false;
    this._textContent = '';
    this.value = '';
    this.dateTime = '';
    this.style = {};
    this.classList = new FakeClassList(this);
    this.className = className;
    this.listeners = new Map();
    this.capturedPointers = new Set();
    this.pointerCaptureCalls = [];
    this.pointerReleaseCalls = [];
  }

  get className() {
    return this.classList.toString();
  }

  set className(value) {
    this.classList.setFromString(value);
  }

  get textContent() {
    return this._textContent + this.children.map((child) => child.textContent).join('');
  }

  set textContent(value) {
    this.children.forEach((child) => { child.parentNode = null; });
    this.children = [];
    this._textContent = String(value ?? '');
  }

  get nextSibling() {
    if (!this.parentNode) return null;
    const siblings = this.parentNode.children;
    const index = siblings.indexOf(this);
    return index >= 0 ? siblings[index + 1] || null : null;
  }

  append(...nodes) {
    for (const node of nodes) {
      if (node instanceof FakeDocumentFragment) {
        this.append(...node.children);
        node.children = [];
      } else {
        if (node.parentNode) node.remove();
        node.parentNode = this;
        this.children.push(node);
      }
    }
  }

  insertBefore(node, referenceNode) {
    if (node instanceof FakeDocumentFragment) {
      this.insertBeforeFragment(node, referenceNode);
      return;
    }

    if (node.parentNode) node.remove();

    const index = referenceNode ? this.children.indexOf(referenceNode) : -1;
    node.parentNode = this;

    if (index < 0) this.children.push(node);
    else this.children.splice(index, 0, node);
  }

  insertBeforeFragment(fragment, referenceNode) {
    for (const child of [...fragment.children]) {
      this.insertBefore(child, referenceNode);
    }
    fragment.children = [];
  }

  replaceChildren(...nodes) {
    this.children.forEach((child) => { child.parentNode = null; });
    this.children = [];
    this._textContent = '';
    this.append(...nodes);
  }

  remove() {
    if (!this.parentNode) return;
    this.parentNode.children = this.parentNode.children.filter((child) => child !== this);
    this.parentNode = null;
  }

  setAttribute(name, value) {
    this.attributes.set(name, String(value));

    if (name.startsWith('data-')) {
      const key = name.slice(5).replace(/-([a-z])/g, (_, letter) => letter.toUpperCase());
      this.dataset[key] = String(value);
    }
  }

  removeAttribute(name) {
    this.attributes.delete(name);

    if (name.startsWith('data-')) {
      const key = name.slice(5).replace(/-([a-z])/g, (_, letter) => letter.toUpperCase());
      delete this.dataset[key];
    }
  }

  cloneNode(deep = false) {
    const clone = new FakeElement(this.tagName, this.className);

    clone.dataset = { ...this.dataset };
    clone.attributes = new Map(this.attributes);
    clone.hidden = this.hidden;
    clone.disabled = this.disabled;
    clone.draggable = this.draggable;
    clone._textContent = this._textContent;
    clone.value = this.value;
    clone.dateTime = this.dateTime;
    clone.style = { ...this.style };

    if (deep) {
      for (const child of this.children) {
        clone.append(child.cloneNode(true));
      }
    }

    return clone;
  }

  getBoundingClientRect() {
    return {
      x: 10,
      y: 10,
      top: 10,
      left: 10,
      right: 330,
      bottom: 210,
      width: 320,
      height: 200,
    };
  }

  setPointerCapture(pointerId) {
    this.pointerCaptureCalls.push(pointerId);
    this.capturedPointers.add(pointerId);
  }

  releasePointerCapture(pointerId) {
    this.pointerReleaseCalls.push(pointerId);
    if (!this.capturedPointers.has(pointerId)) {
      throw new Error('Pointer is not captured.');
    }
    this.capturedPointers.delete(pointerId);
  }

  addEventListener(type, listener) {
    const listeners = this.listeners.get(type) || [];
    listeners.push(listener);
    this.listeners.set(type, listeners);
  }

  emit(type, event = {}) {
    for (const listener of this.listeners.get(type) || []) {
      listener({ ...event, target: event.target || this });
    }
  }

  closest(selector) {
    let node = this;
    while (node) {
      if (selector === '[data-drag-handle]' && node.dataset.dragHandle !== undefined) return node;
      if (selector === '[data-order-key]' && node.dataset.orderKey) return node;
      if (
        selector === 'button[data-next-status]'
        && node.tagName === 'BUTTON'
        && node.dataset.nextStatus
      ) return node;
      if (selector === '.order-column' && node.classList.contains('order-column')) return node;
      node = node.parentNode;
    }
    return null;
  }

  contains(target) {
    let node = target;
    while (node) {
      if (node === this) return true;
      node = node.parentNode;
    }
    return false;
  }

  querySelector(selector) {
    if (selector === '[data-empty-state]') {
      return this.children.find((child) => child.dataset.emptyState !== undefined) || null;
    }
    if (selector === '[data-order-list]') {
      return this.children.find((child) => child.dataset.orderList !== undefined) || null;
    }
    if (selector === '[data-order-count]') {
      return this.children.find((child) => child.dataset.orderCount !== undefined) || null;
    }
    if (selector === '#connectionIndicator') return this.connectionIndicator || null;
    return findDescendants(this, (element) => matchesSelector(element, selector))[0] || null;
  }

  querySelectorAll(selector) {
    return findDescendants(this, (element) => matchesSelector(element, selector));
  }
}

function matchesSelector(element, selector) {
  if (selector === 'button') return element.tagName === 'BUTTON';
  if (selector === '.kds-drag-ghost') return element.classList.contains('kds-drag-ghost');
  if (selector === '.kds-drop-placeholder') return element.classList.contains('kds-drop-placeholder');
  return false;
}

class FakeDocumentFragment extends FakeElement {}

function findDescendants(root, predicate, result = []) {
  for (const child of root.children) {
    if (predicate(child)) result.push(child);
    findDescendants(child, predicate, result);
  }
  return result;
}

function makeResponse(status, payload) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => payload,
  };
}

function createKitchenApp({
  statusWritesEnabled,
  locationPort = '',
  locationHostname = '127.0.0.1',
  failNextPatch = false,
  failPatchStatus = 500,
  failOrderFeed = false,
  deferPatch = false,
} = {}) {
  const display = new FakeElement('main');
  const headerIndicator = new FakeElement('span', 'connectivity-dot is-checking');
  display.connectionIndicator = headerIndicator;
  const clock = new FakeElement('time');
  const backendStatus = new FakeElement('span');
  const feedIndicator = new FakeElement('span', 'connectivity-dot is-checking');
  const feedText = new FakeElement('span');
  const notification = new FakeElement('p');
  notification.hidden = true;

  const stageButtons = ['payment', 'preparing', 'ready'].map((status) => {
    const button = new FakeElement('button');
    button.dataset.stageButton = status;
    return button;
  });

  const columns = new Map();

  for (const status of ['payment', 'preparing', 'ready']) {
    const column = new FakeElement('section', 'order-column');
    column.dataset.status = status;

    const count = new FakeElement('span');
    count.dataset.orderCount = '';

    const emptyState = new FakeElement('div');
    emptyState.dataset.emptyState = '';

    const orderList = new FakeElement('div');
    orderList.dataset.orderList = '';

    column.append(count, emptyState, orderList);
    columns.set(status, { column, count, orderList });
  }

  display.append(...[...columns.values()].map(({ column }) => column));

  const elementsById = new Map([
    ['#kitchenDisplay', display],
    ['#systemClock', clock],
    ['#backendStatusText', backendStatus],
    ['#orderFeedIndicator', feedIndicator],
    ['#orderFeedStatusText', feedText],
    ['#kitchenNotification', notification],
  ]);

  const body = new FakeElement('body');
  let pointerHitTarget = null;

  const document = {
    body,
    elementFromPoint: () => pointerHitTarget,
    querySelector: (selector) => elementsById.get(selector) || null,

    querySelectorAll(selector) {
      if (selector === '.order-column') {
        return [...columns.values()].map(({ column }) => column);
      }
      if (selector === '[data-stage-button]') return stageButtons;
      if (selector === '.elapsed-timer') {
        return findDescendants(display, (element) => element.classList.contains('elapsed-timer'));
      }
      return [];
    },

    createElement: (tagName) => new FakeElement(tagName),
    createDocumentFragment: () => new FakeDocumentFragment(),
  };

  let orders = {
    payment: [{
      display_order_number: '007',
      display_order_date: '2026-12-05',
      order_type: 'DINE_IN',
      status: 'PENDING',
      created_at: new Date(Date.now() - 90_000).toISOString(),
      items: [{ name: 'Cheese Pizza', variation: 'Slice', quantity: 2 }],
    }],
    preparing: [],
    ready: [],
  };

  let patchFailure = failNextPatch;
  let deferNextPatch = deferPatch;
  let releasePatch;

  const requests = [];

  const fetch = async (url, options = {}) => {
    requests.push({ url, options });

    if (url.endsWith('/api/health')) {
      return makeResponse(200, { status: 'success' });
    }

    if (url.endsWith('/api/kitchen/orders') && options.method !== 'PATCH') {
      if (failOrderFeed) return makeResponse(503, { status: 'error' });
      return makeResponse(200, structuredClone({ status: 'success', orders }));
    }

    if (options.method === 'PATCH') {
      if (deferNextPatch) {
        deferNextPatch = false;
        await new Promise((resolve) => { releasePatch = resolve; });
      }

      if (patchFailure) {
        patchFailure = false;
        return makeResponse(failPatchStatus, {
          status: 'error',
          message: failPatchStatus === 409
            ? 'Order is stale.'
            : 'Update rejected for test.',
        });
      }

      const request = JSON.parse(options.body);
      const parts = url.split('/');
      const number = decodeURIComponent(parts.at(-2));

      const columnName = Object.keys(orders).find((key) =>
        orders[key].some((order) => order.display_order_number === number));

      if (!columnName) return makeResponse(409, { status: 'error' });

      const order = orders[columnName].find((candidate) =>
        candidate.display_order_number === number);

      const nextColumn = { PENDING: 'preparing', PREPARING: 'ready' }[request.expected_status];

      if (
        order.status !== request.expected_status
        || !nextColumn
        || request.next_status !== { PENDING: 'PREPARING', PREPARING: 'READY' }[request.expected_status]
      ) {
        return makeResponse(400, { status: 'error' });
      }

      orders[columnName] = orders[columnName].filter((candidate) => candidate !== order);
      order.status = request.next_status;
      orders[nextColumn].push(order);

      return makeResponse(200, {
        status: 'success',
        order: {
          display_order_date: order.display_order_date,
          display_order_number: number,
          order_status: request.next_status,
        },
      });
    }

    throw new Error(`Unexpected frontend request: ${url}`);
  };

  function setServerStatus(status) {
    const columnStatuses = {
      payment: 'PENDING',
      preparing: 'PREPARING',
      ready: 'READY',
    };

    const sourceColumn = Object.keys(orders).find((key) =>
      orders[key].some((order) => order.status === columnStatuses[key]));

    const order = sourceColumn && orders[sourceColumn].find(
      (candidate) => candidate.status === columnStatuses[sourceColumn],
    );

    if (!order) throw new Error('The mocked server order was not found.');

    const nextColumn = {
      PENDING: 'payment',
      PREPARING: 'preparing',
      READY: 'ready',
    }[status];

    if (!nextColumn) throw new Error(`Unsupported mocked server status: ${status}`);

    orders[sourceColumn] = orders[sourceColumn].filter((candidate) => candidate !== order);
    order.status = status;
    orders[nextColumn].push(order);
  }

  let timerId = 0;
  const fakeClock = { now: Date.now() };

  const TestDate = new Proxy(Date, {
    get(target, property) {
      return property === 'now'
        ? () => fakeClock.now
        : Reflect.get(target, property, target);
    },
  });

  const startedIntervals = [];
  const windowListeners = new Map();

  const window = {
    DMF_API_BASE_URL: 'http://127.0.0.1:3001',
    DMF_KDS_STATUS_WRITES_ENABLED: statusWritesEnabled,

    location: {
      port: locationPort,
      hostname: locationHostname,
      origin: locationPort === '8443'
        ? `https://${locationHostname}:8443`
        : `http://${locationHostname}:4179`,
    },

    setTimeout: () => ++timerId,
    clearTimeout() {},

    setInterval: (callback, intervalMs) => {
      const id = ++timerId;
      startedIntervals.push({ id, callback, intervalMs });
      return id;
    },

    clearInterval() {},

    addEventListener(type, listener) {
      const listeners = windowListeners.get(type) || [];
      listeners.push(listener);
      windowListeners.set(type, listeners);
    },
  };

  const context = {
    document,
    window,
    fetch,
    AbortController,
    Date: TestDate,
    Intl,
    console,
    structuredClone,
  };

  const appPath = path.join(__dirname, 'app.js');

  vm.runInNewContext(
    fs.readFileSync(appPath, 'utf8'),
    context,
    { filename: appPath },
  );

  return {
    display,
    body,
    feedText,
    notification,
    stageButtons,
    columns,
    requests,
    startedIntervals,

    emitWindow(type, event) {
      pointerHitTarget = event.hitTarget || event.target || null;

      const captureTarget = event.pointerId === undefined
        ? null
        : findDescendants(display, (element) =>
          element.capturedPointers.has(event.pointerId))[0];

      try {
        for (const listener of windowListeners.get(type) || []) {
          listener({ ...event, target: captureTarget || event.target });
        }
      } finally {
        pointerHitTarget = null;
      }
    },

    advanceTime(milliseconds) {
      fakeClock.now += milliseconds;
    },

    releasePatch() {
      releasePatch?.();
    },

    setServerStatus,
    getOrders: () => orders,
  };
}

async function settleFrontend() {
  for (let index = 0; index < 8; index += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
}

function getOrderCard(orderList) {
  return orderList.children.find((child) => child.dataset.orderKey);
}

function getActionButton(card) {
  return card.children.find((child) => child.classList.contains('order-action'));
}

function getOrderNumberButton(card) {
  const header = card.children.find((child) => child.classList.contains('order-card-header'));
  return header.children[0];
}

function getDragGrip(card) {
  return findDescendants(card, (element) => element.dataset.dragHandle !== undefined)[0];
}

function getDragGhost(body) {
  return body.children.find((element) => element.classList.contains('kds-drag-ghost'));
}

function getDropPlaceholder(orderList) {
  return orderList.children.find((element) =>
    element.classList.contains('kds-drop-placeholder'));
}

test('Kitchen View opens directly to the board and fetches the public feed', async () => {
  const app = createKitchenApp();

  assert.equal(app.display.hidden, false);
  await settleFrontend();

  assert.equal(app.display.hidden, false);
  assert.equal(app.feedText.textContent, 'Order feed connected');
  assert.ok(getOrderCard(app.columns.get('payment').orderList));
  assert.equal(app.columns.get('payment').count.textContent, '1');
  assert.equal(app.columns.get('preparing').count.textContent, '0');
  assert.equal(app.requests.some(({ url }) => url.includes('/api/auth/')), false);
  assert.ok(app.startedIntervals.some(({ intervalMs }) => intervalMs === 5_000));
});

test('local write controls send the guarded adjacent transition without credentials', async () => {
  const app = createKitchenApp();
  await settleFrontend();

  const paymentList = app.columns.get('payment').orderList;
  const button = getActionButton(getOrderCard(paymentList));

  assert.equal(button.textContent, 'START PREPARING');

  paymentList.emit('click', { target: button });
  await settleFrontend();

  const patch = app.requests.find(({ options }) => options.method === 'PATCH');

  assert.ok(patch);
  assert.equal(patch.options.credentials, 'omit');
  assert.equal(patch.options.headers['Content-Type'], 'application/json');
  assert.equal(patch.options.headers['X-KDS-Action'], 'status-transition');
  assert.equal(patch.options.headers['X-CSRF-Token'], undefined);

  assert.deepEqual(JSON.parse(patch.options.body), {
    expected_status: 'PENDING',
    next_status: 'PREPARING',
  });

  assert.equal(app.getOrders().payment.length, 0);

  assert.equal(
    getActionButton(getOrderCard(app.columns.get('preparing').orderList)).textContent,
    'MARK READY',
  );
});

test('gateway runtime enables actions only on the configured Kong origin', async () => {
  const app = createKitchenApp({ statusWritesEnabled: false });
  await settleFrontend();

  const card = getOrderCard(app.columns.get('payment').orderList);

  assert.equal(getActionButton(card), undefined);
  assert.equal(card.draggable, false);

  app.columns.get('payment').orderList.emit('click', { target: card });
  await settleFrontend();

  assert.equal(app.requests.some(({ options }) => options.method === 'PATCH'), false);

  const runtimeConfig = fs.readFileSync(
    path.join(__dirname, '..', 'docker', 'gateway-runtime-config.js'),
    'utf8',
  );

  assert.match(runtimeConfig, /KDS_GATEWAY_ORIGINS\.has\(window\.location\.origin\)/);
  assert.match(runtimeConfig, /DMF_KDS_STATUS_WRITES_ENABLED = true/);

  const gateway = createKitchenApp({
    locationPort: '8443',
    locationHostname: 'localhost',
    statusWritesEnabled: true,
  });

  await settleFrontend();

  assert.ok(getActionButton(getOrderCard(gateway.columns.get('payment').orderList)));

  const unknownGateway = createKitchenApp({
    locationPort: '8443',
    locationHostname: 'untrusted.test',
  });

  await settleFrontend();

  assert.equal(
    getActionButton(getOrderCard(unknownGateway.columns.get('payment').orderList)),
    undefined,
  );
});

test('status updates reject stale responses without removing the order', async () => {
  const app = createKitchenApp({
    failNextPatch: true,
    failPatchStatus: 409,
  });

  await settleFrontend();

  const list = app.columns.get('payment').orderList;

  list.emit('click', {
    target: getActionButton(getOrderCard(list)),
  });

  await settleFrontend();

  assert.equal(app.getOrders().payment.length, 1);
  assert.ok(getOrderCard(app.columns.get('payment').orderList));
  assert.equal(app.getOrders().preparing.length, 0);
  assert.equal(app.notification.hidden, false);
  assert.equal(app.notification.dataset.type, 'error');
  assert.match(app.notification.textContent, /Order is stale/);
});

test('status controls stay unavailable while the public order feed is disconnected', async () => {
  const app = createKitchenApp({ failOrderFeed: true });

  await settleFrontend();

  const card = getOrderCard(app.columns.get('payment').orderList);

  assert.equal(app.feedText.textContent, 'Order feed unavailable');
  assert.equal(card, undefined);
  assert.equal(app.requests.some(({ options }) => options.method === 'PATCH'), false);
});

test('pointer drag uses a full-card ghost and rejects skipped stages', async () => {
  const app = createKitchenApp();
  await settleFrontend();

  const paymentList = app.columns.get('payment').orderList;
  const paymentCard = getOrderCard(paymentList);
  const grip = getDragGrip(paymentCard);

  paymentList.emit('pointerdown', {
    target: grip,
    pointerId: 1,
    button: 0,
    clientX: 10,
    clientY: 10,
    preventDefault() {},
  });

  assert.equal(paymentCard.classList.contains('is-holding'), true);

  app.emitWindow('pointermove', {
    target: app.columns.get('ready').column,
    pointerId: 1,
    clientX: 30,
    clientY: 40,
    preventDefault() {},
  });

  assert.equal(
    app.columns.get('ready').column.classList.contains('is-valid-drop-target'),
    false,
  );

  const ghost = getDragGhost(app.body);
  const placeholder = getDropPlaceholder(paymentList);

  assert.ok(ghost, 'A full-card drag ghost should be added to the document body.');
  assert.ok(ghost.classList.contains('kds-drag-ghost'));
  assert.ok(placeholder, 'A placeholder should preserve the original card position.');
  assert.ok(ghost.children.length > 0, 'The ghost should contain the cloned card content.');
  assert.equal(paymentCard.classList.contains('is-dragging'), true);

  app.emitWindow('pointerup', {
    target: app.columns.get('ready').column,
    pointerId: 1,
    clientX: 30,
    clientY: 40,
  });

  assert.equal(getDragGhost(app.body), undefined);
  assert.equal(getDropPlaceholder(paymentList), undefined);
  assert.equal(app.requests.some(({ options }) => options.method === 'PATCH'), false);

  paymentList.emit('pointerdown', {
    target: grip,
    pointerId: 2,
    button: 0,
    clientX: 10,
    clientY: 10,
    preventDefault() {},
  });

  app.emitWindow('pointermove', {
    target: app.columns.get('preparing').column,
    pointerId: 2,
    clientX: 30,
    clientY: 40,
    preventDefault() {},
  });

  assert.equal(
    app.columns.get('preparing').column.classList.contains('is-valid-drop-target'),
    true,
  );

  assert.ok(getDragGhost(app.body));
  assert.ok(getDropPlaceholder(paymentList));

  app.emitWindow('pointerup', {
    target: app.columns.get('preparing').column,
    pointerId: 2,
    clientX: 30,
    clientY: 40,
  });

  await settleFrontend();

  const preparingList = app.columns.get('preparing').orderList;

  assert.equal(app.getOrders().payment.length, 0);
  assert.equal(app.getOrders().preparing.length, 1);
  assert.equal(app.columns.get('payment').count.textContent, '0');
  assert.equal(app.columns.get('preparing').count.textContent, '1');
  assert.equal(getDragGhost(app.body), undefined);
  assert.equal(getDropPlaceholder(paymentList), undefined);

  const preparingCard = getOrderCard(preparingList);
  const patchCount = app.requests.filter(({ options }) => options.method === 'PATCH').length;

  preparingList.emit('pointerdown', {
    target: getDragGrip(preparingCard),
    pointerId: 3,
    button: 0,
    clientX: 10,
    clientY: 10,
    preventDefault() {},
  });

  app.emitWindow('pointermove', {
    target: app.columns.get('payment').column,
    pointerId: 3,
    clientX: 30,
    clientY: 40,
    preventDefault() {},
  });

  app.emitWindow('pointerup', {
    target: app.columns.get('payment').column,
    pointerId: 3,
    clientX: 30,
    clientY: 40,
  });

  await settleFrontend();

  assert.equal(
    app.requests.filter(({ options }) => options.method === 'PATCH').length,
    patchCount,
  );

  preparingList.emit('click', {
    target: getOrderNumberButton(getOrderCard(preparingList)),
  });

  await settleFrontend();

  assert.equal(app.getOrders().ready.length, 1);
  assert.equal(
    getActionButton(getOrderCard(app.columns.get('ready').orderList)),
    undefined,
  );
});

test('dragging from the order number advances once and suppresses its synthesized click', async () => {
  const app = createKitchenApp();
  await settleFrontend();

  const list = app.columns.get('payment').orderList;
  const card = getOrderCard(list);
  const orderNumber = getOrderNumberButton(card);

  list.emit('pointerdown', {
    target: orderNumber,
    pointerId: 20,
    button: 0,
    clientX: 10,
    clientY: 10,
  });

  assert.equal(
    app.requests.filter(({ options }) => options.method === 'PATCH').length,
    0,
  );

  app.emitWindow('pointermove', {
    target: app.columns.get('preparing').column,
    pointerId: 20,
    clientX: 18,
    clientY: 10,
    preventDefault() {},
  });

  assert.equal(card.classList.contains('is-dragging'), true);
  assert.ok(getDragGhost(app.body));
  assert.ok(getDropPlaceholder(list));

  app.emitWindow('pointerup', {
    target: app.columns.get('preparing').column,
    pointerId: 20,
    clientX: 18,
    clientY: 10,
  });

  list.emit('click', { target: card });
  await settleFrontend();

  assert.equal(
    app.requests.filter(({ options }) => options.method === 'PATCH').length,
    1,
  );

  assert.equal(app.getOrders().payment.length, 0);
  assert.equal(app.getOrders().preparing.length, 1);
  assert.equal(getDragGhost(app.body), undefined);
  assert.equal(getDropPlaceholder(list), undefined);
});

test('dragging from a non-button area of the card is supported', async () => {
  const app = createKitchenApp();
  await settleFrontend();

  const list = app.columns.get('payment').orderList;
  const card = getOrderCard(list);

  const description = findDescendants(
    card,
    (element) => element.classList.contains('order-item-description'),
  )[0];

  list.emit('pointerdown', {
    target: description,
    pointerId: 21,
    button: 0,
    clientX: 10,
    clientY: 10,
  });

  app.emitWindow('pointermove', {
    target: app.columns.get('preparing').column,
    pointerId: 21,
    clientX: 18,
    clientY: 10,
    preventDefault() {},
  });

  assert.ok(getDragGhost(app.body));
  assert.ok(getDropPlaceholder(list));

  app.emitWindow('pointerup', {
    target: app.columns.get('preparing').column,
    pointerId: 21,
    clientX: 18,
    clientY: 10,
  });

  await settleFrontend();

  assert.equal(app.getOrders().payment.length, 0);
  assert.equal(app.getOrders().preparing.length, 1);
  assert.equal(app.requests.filter(({ options }) => options.method === 'PATCH').length, 1);
  assert.equal(getDragGhost(app.body), undefined);
  assert.equal(getDropPlaceholder(list), undefined);
});

test('an order-number tap below the drag threshold advances one adjacent stage', async () => {
  const app = createKitchenApp();
  await settleFrontend();

  const list = app.columns.get('payment').orderList;
  const card = getOrderCard(list);
  const orderNumber = getOrderNumberButton(card);

  list.emit('pointerdown', {
    target: orderNumber,
    pointerId: 22,
    button: 0,
    clientX: 10,
    clientY: 10,
  });

  assert.deepEqual(card.pointerCaptureCalls, [22]);

  app.emitWindow('pointermove', {
    target: orderNumber,
    pointerId: 22,
    clientX: 17,
    clientY: 10,
    preventDefault() {},
  });

  assert.equal(card.classList.contains('is-dragging'), false);
  assert.equal(getDragGhost(app.body), undefined);

  app.emitWindow('pointerup', {
    target: orderNumber,
    pointerId: 22,
    clientX: 17,
    clientY: 10,
  });

  assert.deepEqual(card.pointerReleaseCalls, [22]);
  assert.equal(
    app.requests.filter(({ options }) => options.method === 'PATCH').length,
    0,
  );

  list.emit('click', { target: card });
  await settleFrontend();

  assert.equal(
    app.requests.filter(({ options }) => options.method === 'PATCH').length,
    1,
  );

  assert.equal(app.getOrders().payment.length, 0);
  assert.equal(app.getOrders().preparing.length, 1);
});

test('pointer capture failure keeps an order-number click usable', async () => {
  const app = createKitchenApp();
  await settleFrontend();

  const list = app.columns.get('payment').orderList;
  const card = getOrderCard(list);
  const orderNumber = getOrderNumberButton(card);

  card.setPointerCapture = () => {
    throw new Error('Pointer capture unavailable.');
  };

  list.emit('pointerdown', {
    target: orderNumber,
    pointerId: 24,
    button: 0,
    clientX: 10,
    clientY: 10,
  });

  app.emitWindow('pointerup', {
    target: orderNumber,
    pointerId: 24,
    clientX: 10,
    clientY: 10,
  });

  list.emit('click', { target: orderNumber });
  await settleFrontend();

  assert.deepEqual(card.pointerReleaseCalls, []);
  assert.equal(app.getOrders().payment.length, 0);
  assert.equal(app.getOrders().preparing.length, 1);
});

test('pointer cancellation clears the full-card drag visuals without sending a PATCH', async () => {
  const app = createKitchenApp();
  await settleFrontend();

  const list = app.columns.get('payment').orderList;
  const card = getOrderCard(list);

  list.emit('pointerdown', {
    target: getOrderNumberButton(card),
    pointerId: 23,
    button: 0,
    clientX: 10,
    clientY: 10,
  });

  assert.deepEqual(card.pointerCaptureCalls, [23]);

  app.emitWindow('pointermove', {
    target: app.columns.get('preparing').column,
    pointerId: 23,
    clientX: 18,
    clientY: 10,
    preventDefault() {},
  });

  assert.ok(getDragGhost(app.body));
  assert.ok(getDropPlaceholder(list));

  app.emitWindow('pointercancel', { pointerId: 23 });

  assert.deepEqual(card.pointerReleaseCalls, [23]);
  assert.equal(card.capturedPointers.has(23), false);

  assert.equal(
    app.requests.filter(({ options }) => options.method === 'PATCH').length,
    0,
  );

  assert.equal(card.classList.contains('is-holding'), false);
  assert.equal(card.classList.contains('is-dragging'), false);
  assert.equal(getDragGhost(app.body), undefined);
  assert.equal(getDropPlaceholder(list), undefined);

  assert.equal(
    app.columns.get('preparing').column.classList.contains('is-valid-drop-target'),
    false,
  );
});

test('pointer drag cancels if the server changes an order stage mid-gesture', async () => {
  const app = createKitchenApp();
  await settleFrontend();

  const paymentList = app.columns.get('payment').orderList;
  const card = getOrderCard(paymentList);

  paymentList.emit('pointerdown', {
    target: getDragGrip(card),
    pointerId: 7,
    button: 0,
    clientX: 10,
    clientY: 10,
    preventDefault() {},
  });

  app.setServerStatus('PREPARING');
  app.startedIntervals.find(({ intervalMs }) => intervalMs === 5_000).callback();

  await settleFrontend();

  assert.equal(getOrderCard(paymentList), card);

  app.emitWindow('pointermove', {
    target: app.columns.get('ready').column,
    pointerId: 7,
    clientX: 30,
    clientY: 40,
    preventDefault() {},
  });

  assert.equal(
    app.columns.get('ready').column.classList.contains('is-valid-drop-target'),
    false,
  );

  assert.ok(getDragGhost(app.body));
  assert.ok(getDropPlaceholder(paymentList));

  app.emitWindow('pointerup', {
    target: app.columns.get('ready').column,
    pointerId: 7,
    clientX: 30,
    clientY: 40,
  });

  await settleFrontend();

  assert.equal(getOrderCard(paymentList), undefined);
  assert.equal(app.getOrders().preparing.length, 1);
  assert.equal(app.getOrders().ready.length, 0);

  assert.equal(
    app.requests.filter(({ options }) => options.method === 'PATCH').length,
    0,
  );

  assert.equal(getDragGhost(app.body), undefined);
  assert.equal(getDropPlaceholder(paymentList), undefined);
});

test('Kitchen markup contains only the directly accessible order board', () => {
  const html = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
  const css = fs.readFileSync(path.join(__dirname, 'styles.css'), 'utf8');

  assert.match(html, /<main id="kitchenDisplay" class="kitchen-display">/);
  assert.doesNotMatch(html, /kitchenWelcomeScreen|kitchenLoginScreen|kitchenLogoutButton/);
  assert.doesNotMatch(html, /<main id="kitchenDisplay"[^>]*hidden/);
  assert.doesNotMatch(css, /kitchen-auth-view|kitchen-login-card|kitchen-logout-button/);
  assert.match(css, /\.kitchen-display\[hidden\]\s*\{\s*display:\s*none/);

  for (const column of ['PAYMENT', 'PREPARING', 'READY']) {
    assert.match(html, new RegExp(`<h2[^>]*>${column}<\\/h2>`));
  }

  assert.equal((html.match(/data-order-count/g) || []).length, 3);

  assert.match(
    fs.readFileSync(path.join(__dirname, 'app.js'), 'utf8'),
    /dataset\.dragHandle = ''/,
  );
});

test('responsive Kitchen styles retain tablet stage switching and mobile layout', () => {
  const css = fs.readFileSync(path.join(__dirname, 'styles.css'), 'utf8');

  assert.match(css, /@media\s*\(max-width:\s*900px\)/);
  assert.match(css, /@media\s*\(max-width:\s*480px\)/);
  assert.match(css, /\.kitchen-display\[data-active-stage="payment"\]/);
  assert.match(css, /@media\s*\(max-width:\s*640px\)/);
  assert.match(css, /\.stage-switcher\s*\{\s*display:\s*grid/s);

  assert.match(css, /\.kds-drag-ghost/);
  assert.match(css, /\.kds-drop-placeholder/);
  assert.match(css, /:has\(\.order-card\.is-dragging\)/);
});

test('elapsed preparation timers update on their live interval', async () => {
  const app = createKitchenApp();
  await settleFrontend();

  const card = getOrderCard(app.columns.get('payment').orderList);

  const timer = findDescendants(
    card,
    (element) => element.classList.contains('elapsed-timer'),
  )[0];

  assert.equal(timer.textContent, '1m 30s');

  app.advanceTime(30_000);
  app.startedIntervals.find(({ intervalMs }) => intervalMs === 15_000).callback();

  assert.equal(timer.textContent, '2m 00s');
});

test('tap submissions are deduplicated while a server transition is pending', async () => {
  const app = createKitchenApp({ deferPatch: true });
  await settleFrontend();

  const list = app.columns.get('payment').orderList;
  const card = getOrderCard(list);
  const action = getActionButton(card);

  list.emit('click', { target: action });
  await settleFrontend();

  list.emit('click', {
    target: getOrderNumberButton(getOrderCard(list)),
  });

  await settleFrontend();

  assert.equal(
    app.requests.filter(({ options }) => options.method === 'PATCH').length,
    1,
  );

  assert.equal(app.getOrders().payment.length, 1);

  app.releasePatch();
  await settleFrontend();

  assert.equal(app.getOrders().preparing.length, 1);
});
