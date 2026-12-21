const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { after, before, test } = require('node:test');

const ATTEMPT_KEY = 'dmf_pending_order_attempt';
const SESSION_KEY = 'dmf_order_session';
const TAB_ID_KEY = 'dmf_order_tab_id';
const SESSION_ID = 'customer-session-1';
const ATTEMPT_ID = '7c9d35b2-b2f4-4e16-a4dd-73d2a23b8b2f';
const ORDER_DATA = {
  order_type: 'DINE_IN',
  payment_method: 'CASH',
  items: [{ product_id: 7, quantity: 2 }],
};

let OrderService;
let originalGlobals;

class MemoryStorage {
  constructor(initial = {}) {
    this.values = new Map(Object.entries(initial));
  }

  getItem(key) {
    return this.values.has(key) ? this.values.get(key) : null;
  }

  setItem(key, value) {
    this.values.set(key, String(value));
  }

  removeItem(key) {
    this.values.delete(key);
  }
}

class MockLocks {
  constructor(beforeGrant) {
    this.active = false;
    this.beforeGrant = beforeGrant;
  }

  async request(name, options, callback) {
    assert.equal(name, 'dmf-order-submission');
    assert.equal(options.mode, 'exclusive');
    assert.equal(options.ifAvailable, true);
    if (this.active) return callback(null);

    this.active = true;
    try {
      if (this.beforeGrant) this.beforeGrant();
      return await callback({ name });
    } finally {
      this.active = false;
    }
  }
}

function installHarness({
  tabId = 'tab-a',
  attempt,
  fetchImpl = async () => response(200, savedOrder()),
  beforeLockGrant,
} = {}) {
  saveGlobals();
  const localStorage = new MemoryStorage({
    [SESSION_KEY]: SESSION_ID,
    ...(attempt ? { [ATTEMPT_KEY]: JSON.stringify(attempt) } : {}),
  });
  const sessionStorage = new MemoryStorage({ [TAB_ID_KEY]: tabId });
  const locks = new MockLocks(beforeLockGrant);
  globalThis.localStorage = localStorage;
  globalThis.sessionStorage = sessionStorage;
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    enumerable: true,
    writable: true,
    value: { locks },
  });
  globalThis.window = {
    addEventListener() {},
    setTimeout,
    clearTimeout,
  };
  globalThis.fetch = fetchImpl;
  const service = new OrderService();
  return {
    service,
    localStorage,
    sessionStorage,
    locks,
    setTabId(value) {
      sessionStorage.setItem(TAB_ID_KEY, value);
    },
    getAttempt() {
      const serialized = localStorage.getItem(ATTEMPT_KEY);
      return serialized === null ? null : JSON.parse(serialized);
    },
  };
}

function setMockNavigator(locks) {
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    enumerable: true,
    writable: true,
    value: { locks },
  });
}

function saveGlobals() {
  if (originalGlobals) return;
  originalGlobals = new Map();
  ['localStorage', 'sessionStorage', 'navigator', 'window', 'fetch'].forEach((key) => {
    originalGlobals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  });
}

function restoreGlobals() {
  if (!originalGlobals) return;
  originalGlobals.forEach((descriptor, key) => {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else delete globalThis[key];
  });
  originalGlobals = null;
}

function staleAttempt(ownerTabId = 'tab-old', orderData = ORDER_DATA) {
  const payload = structuredClone(orderData);
  return {
    key: ATTEMPT_ID,
    fingerprint: JSON.stringify(payload),
    payload,
    state: 'pending',
    ownerTabId,
  };
}

function savedOrder() {
  return {
    order_number: 'A-104',
    created_at: '2026-12-07T10:00:00.000Z',
    subtotal: '100.00',
    total: '100.00',
    items: [],
  };
}

function response(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    async json() {
      return body;
    },
  };
}

function defer() {
  let resolve;
  let reject;
  const promise = new Promise((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

function orderRequest(fetchCall) {
  return {
    url: 'http://localhost:3000/api/orders',
    method: fetchCall.options.method,
    key: fetchCall.options.headers['Idempotency-Key'],
    payload: JSON.parse(fetchCall.options.body),
  };
}

before(async () => {
  saveGlobals();
  globalThis.window = {
    DMF_API_BASE_URL: 'http://localhost:3000',
    addEventListener() {},
    setTimeout,
    clearTimeout,
  };
  globalThis.localStorage = new MemoryStorage();
  globalThis.sessionStorage = new MemoryStorage();
  setMockNavigator(new MockLocks());
  globalThis.fetch = async () => response(200, savedOrder());
  ({ OrderService } = await import('../assets/order-service.js'));
});

after(() => {
  restoreGlobals();
});

test('a second tab cannot recover while the first tab holds the Web Lock', async (t) => {
  const requestStarted = defer();
  const serverResponse = defer();
  const requests = [];
  const harness = installHarness({
    fetchImpl: async (url, options) => {
      requests.push({ url, options });
      requestStarted.resolve();
      return serverResponse.promise;
    },
  });
  t.after(restoreGlobals);

  const firstSubmission = harness.service.createOrder({
    ...ORDER_DATA,
    expectedSessionId: SESSION_ID,
  });
  await requestStarted.promise;
  const savedWhileActive = harness.getAttempt();
  harness.setTabId('tab-b');
  const secondTabService = new OrderService();

  await assert.rejects(
    secondTabService.createOrder({
      ...ORDER_DATA,
      expectedSessionId: SESSION_ID,
    }),
    (error) => error.code === 'ORDER_ACTIVE_IN_ANOTHER_TAB' && error.outcome === 'busy',
  );
  await assert.rejects(
    secondTabService.recoverPendingAttempt(savedWhileActive, SESSION_ID),
    (error) => error.code === 'ORDER_ACTIVE_IN_ANOTHER_TAB' && error.outcome === 'busy',
  );
  assert.equal(requests.length, 1);
  assert.deepEqual(harness.getAttempt(), savedWhileActive);

  serverResponse.resolve(response(201, { status: 'success', order: savedOrder() }));
  await firstSubmission;
});

test('a new tab recovers a stale pending attempt after the previous lock is released', async (t) => {
  const requests = [];
  const harness = installHarness({
    attempt: staleAttempt(),
    tabId: 'tab-new',
    fetchImpl: async (url, options) => {
      requests.push({ url, options });
      return response(201, { status: 'success', order: savedOrder() });
    },
  });
  t.after(restoreGlobals);
  const expectedAttempt = harness.getAttempt();

  const order = await harness.service.recoverPendingAttempt(expectedAttempt, SESSION_ID);

  assert.equal(order.order_number, 'A-104');
  assert.equal(requests.length, 1);
  assert.equal(orderRequest(requests[0]).key, ATTEMPT_ID);
  assert.deepEqual(orderRequest(requests[0]).payload, ORDER_DATA);
  assert.deepEqual(harness.getAttempt(), {
    ...expectedAttempt,
    state: 'confirmed',
    ownerTabId: 'tab-new',
    order,
    error: null,
  });
});

test('a pending order with a product missing from the current catalog still recovers unchanged', async (t) => {
  const unavailableProductPayload = {
    ...structuredClone(ORDER_DATA),
    items: [{ product_id: 99999, quantity: 3 }],
  };
  const expectedAttempt = staleAttempt('closed-tab', unavailableProductPayload);
  const requests = [];
  const harness = installHarness({
    attempt: expectedAttempt,
    tabId: 'tab-after-menu-change',
    fetchImpl: async (url, options) => {
      requests.push(orderRequest({ url, options }));
      return response(201, { status: 'success', order: savedOrder() });
    },
  });
  t.after(restoreGlobals);

  await harness.service.recoverPendingAttempt(harness.getAttempt(), SESSION_ID);

  assert.equal(requests.length, 1);
  assert.equal(requests[0].key, expectedAttempt.key);
  assert.deepEqual(requests[0].payload, unavailableProductPayload);
  assert.equal(harness.getAttempt().state, 'confirmed');

  const appSource = fs.readFileSync(
    path.join(__dirname, '..', 'assets', 'app.js'),
    'utf8',
  );
  const recoverySource = appSource.slice(
    appSource.indexOf('async function runPendingOrderRecovery('),
    appSource.indexOf('async function restoreOrderAttempt('),
  );
  assert.match(recoverySource, /restoreAttemptForPayment\(attempt, \{ showUnavailableMessage: false \}\)/);
  assert.doesNotMatch(recoverySource, /if \(!restoreAttemptForPayment/);
});

test('recovery rejects a pending attempt changed before lock acquisition', async (t) => {
  let requestCount = 0;
  let lockMutationApplied = false;
  const harness = installHarness({
    attempt: staleAttempt(),
    tabId: 'tab-storage-race',
    beforeLockGrant() {
      const changed = harness.getAttempt();
      changed.payload.items[0].quantity += 1;
      changed.fingerprint = JSON.stringify(changed.payload);
      harness.localStorage.setItem(ATTEMPT_KEY, JSON.stringify(changed));
      lockMutationApplied = true;
    },
    fetchImpl: async () => {
      requestCount += 1;
      return response(201, { status: 'success', order: savedOrder() });
    },
  });
  t.after(restoreGlobals);
  const observedAttempt = harness.getAttempt();
  assert.equal(globalThis.navigator.locks, harness.locks);
  assert.equal(harness.locks.active, false);
  const recovery = harness.service.recoverPendingAttempt(observedAttempt, SESSION_ID);
  assert.equal(lockMutationApplied, true);

  await assert.rejects(
    recovery,
    (error) => error.code === 'ORDER_ATTEMPT_CHANGED',
  );

  assert.equal(lockMutationApplied, true);
  assert.equal(requestCount, 0);
  assert.equal(harness.getAttempt().state, 'pending');
  assert.equal(harness.getAttempt().ownerTabId, 'tab-old');
  assert.equal(harness.locks.active, false);
});

test('recovery retains a pending attempt with a mismatched fingerprint without posting', async (t) => {
  let requestCount = 0;
  const malformed = staleAttempt();
  malformed.fingerprint = `${malformed.fingerprint} `;
  const originalSerializedAttempt = JSON.stringify(malformed);
  const harness = installHarness({
    attempt: malformed,
    tabId: 'tab-invalid-fingerprint',
    fetchImpl: async () => {
      requestCount += 1;
      return response(201, { status: 'success', order: savedOrder() });
    },
  });
  t.after(restoreGlobals);

  await assert.rejects(
    harness.service.recoverPendingAttempt(harness.getAttempt(), SESSION_ID),
    (error) => error.code === 'ORDER_ATTEMPT_CHANGED',
  );

  assert.equal(requestCount, 0);
  assert.equal(harness.localStorage.getItem(ATTEMPT_KEY), originalSerializedAttempt);
  assert.deepEqual(harness.getAttempt(), malformed);
  assert.equal(harness.locks.active, false);
});

test('recovery reuses the saved idempotency key and payload exactly', async (t) => {
  const calls = [];
  const harness = installHarness({
    attempt: staleAttempt(),
    tabId: 'tab-recovering',
    fetchImpl: async (url, options) => {
      calls.push(orderRequest({ url, options }));
      return response(201, { status: 'success', order: savedOrder() });
    },
  });
  t.after(restoreGlobals);
  const expected = harness.getAttempt();

  await harness.service.recoverPendingAttempt(expected, SESSION_ID);

  assert.equal(calls[0].key, expected.key);
  assert.deepEqual(calls[0].payload, expected.payload);
});

test('an idempotency replay returns the committed order without creating a duplicate', async (t) => {
  const requests = [];
  const committedOrders = new Map();
  const harness = installHarness({
    attempt: staleAttempt(),
    tabId: 'tab-reopened',
    fetchImpl: async (url, options) => {
      const request = orderRequest({ url, options });
      requests.push(request);
      const existing = committedOrders.get(request.key);
      if (existing) {
        assert.deepEqual(existing.payload, request.payload);
        return response(200, { status: 'success', order: existing.order });
      }
      const created = { payload: request.payload, order: savedOrder() };
      committedOrders.set(request.key, created);
      if (requests.length === 1) throw new TypeError('Connection dropped after commit');
      return response(201, { status: 'success', order: created.order });
    },
  });
  t.after(restoreGlobals);
  const firstAttempt = harness.getAttempt();

  await assert.rejects(
    harness.service.recoverPendingAttempt(firstAttempt, SESSION_ID),
    (error) => error.outcome === 'unknown',
  );
  const retrySnapshot = harness.getAttempt();
  const recovered = await harness.service.recoverPendingAttempt(retrySnapshot, SESSION_ID);

  assert.equal(requests.length, 2);
  assert.equal(committedOrders.size, 1);
  assert.equal(requests[0].key, requests[1].key);
  assert.deepEqual(requests[0].payload, requests[1].payload);
  assert.equal(recovered.order_number, 'A-104');
});

test('recovery retries the exact attempt when the server did not commit the first request', async (t) => {
  const requests = [];
  let createdOrders = 0;
  const harness = installHarness({
    attempt: staleAttempt(),
    tabId: 'tab-retry',
    fetchImpl: async (url, options) => {
      requests.push(orderRequest({ url, options }));
      if (requests.length === 1) throw new TypeError('Connection dropped before commit');
      createdOrders += 1;
      return response(201, { status: 'success', order: savedOrder() });
    },
  });
  t.after(restoreGlobals);

  await assert.rejects(
    harness.service.recoverPendingAttempt(harness.getAttempt(), SESSION_ID),
    (error) => error.outcome === 'unknown',
  );
  const retrySnapshot = harness.getAttempt();
  await harness.service.recoverPendingAttempt(retrySnapshot, SESSION_ID);

  assert.equal(createdOrders, 1);
  assert.equal(requests[0].key, requests[1].key);
  assert.deepEqual(requests[0].payload, requests[1].payload);
});

test('an ambiguous server response retains the pending attempt and its idempotency key', async (t) => {
  const harness = installHarness({
    attempt: staleAttempt(),
    tabId: 'tab-ambiguous',
    fetchImpl: async () => response(503, { status: 'error', message: 'Unavailable' }),
  });
  t.after(restoreGlobals);
  const original = harness.getAttempt();

  await assert.rejects(
    harness.service.recoverPendingAttempt(original, SESSION_ID),
    (error) => error.outcome === 'unknown',
  );

  const retained = harness.getAttempt();
  assert.equal(retained.state, 'pending');
  assert.equal(retained.key, original.key);
  assert.deepEqual(retained.payload, original.payload);
  assert.equal(retained.ownerTabId, 'tab-ambiguous');
});

test('a definite client rejection keeps the existing rejected-attempt behavior', async (t) => {
  const harness = installHarness({
    attempt: staleAttempt(),
    tabId: 'tab-rejected',
    fetchImpl: async () => response(400, { status: 'error', message: 'Invalid order' }),
  });
  t.after(restoreGlobals);

  await assert.rejects(
    harness.service.recoverPendingAttempt(harness.getAttempt(), SESSION_ID),
    (error) => error.outcome === 'rejected' && error.code === 'ORDER_REJECTED',
  );

  const rejected = harness.getAttempt();
  assert.equal(rejected.state, 'rejected');
  assert.equal(rejected.key, ATTEMPT_ID);
});

test('a confirmed attempt is returned without submitting another request', async (t) => {
  let requestCount = 0;
  const payload = structuredClone(ORDER_DATA);
  const order = savedOrder();
  const attempt = {
    key: ATTEMPT_ID,
    fingerprint: JSON.stringify(payload),
    payload,
    state: 'confirmed',
    ownerTabId: 'tab-a',
    order,
  };
  const harness = installHarness({
    attempt,
    fetchImpl: async () => {
      requestCount += 1;
      return response(201, { status: 'success', order });
    },
  });
  t.after(restoreGlobals);

  const result = await harness.service.createOrder({
    ...ORDER_DATA,
    expectedSessionId: SESSION_ID,
  });

  assert.equal(result.order_number, order.order_number);
  assert.equal(requestCount, 0);
});

test('a different payload cannot replace an unresolved attempt', async (t) => {
  let requestCount = 0;
  const harness = installHarness({
    attempt: staleAttempt(),
    tabId: 'tab-different-payload',
    fetchImpl: async () => {
      requestCount += 1;
      return response(201, { status: 'success', order: savedOrder() });
    },
  });
  t.after(restoreGlobals);
  const original = harness.getAttempt();

  await assert.rejects(
    harness.service.createOrder({
      ...ORDER_DATA,
      items: [{ product_id: 8, quantity: 1 }],
      expectedSessionId: SESSION_ID,
    }),
    (error) => error.code === 'ORDER_ATTEMPT_MISMATCH',
  );

  assert.equal(requestCount, 0);
  assert.deepEqual(harness.getAttempt(), original);
});

test('a malformed pending attempt remains unchanged and is not submitted', async (t) => {
  const malformed = {
    ...staleAttempt(),
    payload: {
      order_type: 'DINE_IN',
      payment_method: 'CASH',
      items: [],
    },
    fingerprint: JSON.stringify({
      order_type: 'DINE_IN',
      payment_method: 'CASH',
      items: [],
    }),
  };
  let requestCount = 0;
  const harness = installHarness({
    attempt: malformed,
    tabId: 'tab-invalid-recovery',
    fetchImpl: async () => {
      requestCount += 1;
      return response(201, { status: 'success', order: savedOrder() });
    },
  });
  t.after(restoreGlobals);

  await assert.rejects(
    harness.service.recoverPendingAttempt(harness.getAttempt(), SESSION_ID),
    (error) => error.code === 'ORDER_ATTEMPT_INVALID',
  );

  assert.equal(requestCount, 0);
  assert.deepEqual(harness.getAttempt(), malformed);
  assert.equal(harness.locks.active, false);
  const appSource = fs.readFileSync(
    path.join(__dirname, '..', 'assets', 'app.js'),
    'utf8',
  );
  const recoveryFailureSource = appSource.slice(
    appSource.indexOf('function handlePendingRecoveryFailure('),
    appSource.indexOf('function handleRecoveryNoticeAction('),
  );
  assert.match(recoveryFailureSource, /error\.code === 'ORDER_ATTEMPT_INVALID'/);
  assert.match(recoveryFailureSource, /The attempt was retained; do not start another order/);
});

test('a changed ownerTabId alone does not permanently block pending recovery', async (t) => {
  const harness = installHarness({
    attempt: staleAttempt('closed-tab'),
    tabId: 'reopened-tab',
    fetchImpl: async () => response(200, { status: 'success', order: savedOrder() }),
  });
  t.after(restoreGlobals);

  await harness.service.recoverPendingAttempt(harness.getAttempt(), SESSION_ID);

  assert.equal(harness.getAttempt().state, 'confirmed');
  assert.equal(harness.getAttempt().ownerTabId, 'reopened-tab');
});

test('same-tab pending retries retain their key and receipt workflow remains confirmed-only', async (t) => {
  const requests = [];
  const harness = installHarness({
    attempt: staleAttempt('tab-a'),
    tabId: 'tab-a',
    fetchImpl: async (url, options) => {
      requests.push(orderRequest({ url, options }));
      if (requests.length === 1) throw new TypeError('Connection interrupted');
      return response(200, { status: 'success', order: savedOrder() });
    },
  });
  t.after(restoreGlobals);

  await assert.rejects(
    harness.service.createOrder({ ...ORDER_DATA, expectedSessionId: SESSION_ID }),
    (error) => error.outcome === 'unknown',
  );
  await harness.service.createOrder({ ...ORDER_DATA, expectedSessionId: SESSION_ID });

  assert.equal(requests[0].key, ATTEMPT_ID);
  assert.equal(requests[1].key, ATTEMPT_ID);
  assert.deepEqual(requests[0].payload, ORDER_DATA);
  assert.deepEqual(requests[1].payload, ORDER_DATA);

  const appSource = fs.readFileSync(
    path.join(__dirname, '..', 'assets', 'app.js'),
    'utf8',
  );
  assert.match(appSource, /function recoverPendingOrderAttempt\(attempt\)/);
  assert.match(appSource, /orderService\.recoverPendingAttempt\(/);
  assert.match(appSource, /crossTabCoordination\.recovering = true/);
  assert.match(appSource, /Another tab is still submitting this order/);
  assert.match(appSource, /currentSavedOrder = order;[\s\S]*navigateTo\('confirmation'\)/);
  assert.match(appSource, /if \(attempt\.state === 'confirmed'\)[\s\S]*navigateTo\('confirmation'\)/);
});
