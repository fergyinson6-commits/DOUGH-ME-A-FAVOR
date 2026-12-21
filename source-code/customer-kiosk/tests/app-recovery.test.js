const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');

const SESSION_ID = 'session-1';
const TAB_ID = 'tab-current';
const ATTEMPT_KEY = '2aa6aa01-4fe8-4327-a339-2a786cb7cde4';
const PAYLOAD = {
  order_type: 'DINE_IN',
  payment_method: 'CASH',
  items: [{ product_id: 7, quantity: 2 }],
};
const ORDER = {
  order_number: 'A-104',
  created_at: '2026-12-07T10:00:00.000Z',
  subtotal: '100.00',
  total: '100.00',
  items: [],
};
const appSource = fs.readFileSync(
  path.join(__dirname, '..', 'assets', 'app.js'),
  'utf8',
);

class FakeClassList {
  constructor() {
    this.values = new Set();
  }

  add(value) { this.values.add(value); }
  remove(value) { this.values.delete(value); }
  toggle(value, force) {
    if (force === undefined ? !this.values.has(value) : force) this.values.add(value);
    else this.values.delete(value);
  }
  contains(value) { return value === 'panel-state' || this.values.has(value); }
}

class FakeElement {
  constructor(id = '') {
    this.id = id;
    this.hidden = false;
    this.disabled = false;
    this.checked = false;
    this.value = '';
    this.textContent = '';
    this.innerHTML = '';
    this.children = [];
    this.style = {};
    this.dataset = {};
    this.classList = new FakeClassList();
    this.listeners = new Map();
  }

  addEventListener(name, handler) { this.listeners.set(name, handler); }
  setAttribute() {}
  appendChild(child) { this.children.push(child); return child; }
  append(...children) { this.children.push(...children); }
  add(child) { this.children.push(child); }
  replaceChildren(...children) { this.children = children; }
  querySelector() { return new FakeElement(); }
  querySelectorAll() { return []; }
  closest() { return new FakeElement(); }
  focus() {}
  contains() { return true; }
  getClientRects() { return [1]; }
}

class FakeTimers {
  constructor() {
    this.nextId = 1;
    this.callbacks = new Map();
  }

  setTimeout(callback) {
    const id = this.nextId++;
    this.callbacks.set(id, callback);
    return id;
  }

  clearTimeout(id) { this.callbacks.delete(id); }

  fireAll() {
    const callbacks = [...this.callbacks.values()];
    this.callbacks.clear();
    callbacks.forEach((callback) => callback());
  }
}

class FakeDocument {
  constructor() {
    this.elements = new Map();
    this.screens = [new FakeElement('welcome-screen'), new FakeElement('menu-screen')];
    this.radios = [new FakeElement('cash-radio')];
    this.options = [new FakeElement('cash-option')];
    this.body = new FakeElement('body');
  }

  getElementById(id) {
    if (!this.elements.has(id)) this.elements.set(id, new FakeElement(id));
    return this.elements.get(id);
  }

  createElement() { return new FakeElement(); }

  querySelectorAll(selector) {
    if (selector === '.screen') return this.screens;
    if (selector === '.payment-option input[type="radio"]') return this.radios;
    if (selector === '.payment-option') return this.options;
    return [];
  }

  querySelector() { return new FakeElement(); }
}

class FakeOption extends FakeElement {
  constructor(text, value) {
    super();
    this.textContent = text;
    this.value = value;
  }
}

class MockOrderService {
  constructor({ attempt = pendingAttempt(), tabId = TAB_ID, recover } = {}) {
    this.attempt = attempt;
    this.tabId = tabId;
    this.sessionId = SESSION_ID;
    this.recover = recover || (async () => {
      this.attempt = {
        ...this.attempt,
        state: 'confirmed',
        ownerTabId: this.tabId,
        order: ORDER,
      };
      return ORDER;
    });
    this.recoveryCalls = [];
    this.createOrderCalls = 0;
    this.readError = null;
  }

  subscribe() { return () => {}; }
  verifyCrossTabCoordination() {
    if (this.readError) throw this.readError;
  }
  getStoredAttempt() {
    if (this.readError) throw this.readError;
    return this.attempt;
  }
  getSharedState() {
    return {
      attempt: this.getStoredAttempt(),
      sessionId: this.sessionId,
      tabId: this.tabId,
    };
  }
  recoverPendingAttempt(attempt, sessionId) {
    this.recoveryCalls.push({ attempt: structuredClone(attempt), sessionId });
    return this.recover(attempt, sessionId);
  }
  async createOrder() {
    this.createOrderCalls += 1;
    throw new Error('Normal order creation should not run during recovery.');
  }
  async startNewSession() {
    this.attempt = null;
    this.sessionId = 'session-2';
    return this.sessionId;
  }
}

function pendingAttempt(ownerTabId = 'tab-previous', payload = PAYLOAD) {
  const savedPayload = structuredClone(payload);
  return {
    key: ATTEMPT_KEY,
    fingerprint: JSON.stringify(savedPayload),
    payload: savedPayload,
    state: 'pending',
    ownerTabId,
  };
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

function createHarness(options = {}) {
  const timers = new FakeTimers();
  const document = new FakeDocument();
  const service = new MockOrderService(options);
  const window = {
    DMF_API_BASE_URL: 'http://localhost:3000',
    addEventListener() {},
    setTimeout: timers.setTimeout.bind(timers),
    clearTimeout: timers.clearTimeout.bind(timers),
  };
  const bootstrapIndex = appSource.indexOf("\nif (document.readyState === 'loading')");
  assert.notEqual(bootstrapIndex, -1, 'app bootstrap marker exists');
  const source = appSource
    .slice(0, bootstrapIndex)
    .replace("import { orderService } from './order-service.js';", '');
  const context = {
    AbortController,
    Date,
    Element: FakeElement,
    Error,
    HTMLInputElement: FakeElement,
    Map,
    Math,
    Number,
    Option: FakeOption,
    Promise,
    RegExp,
    Set,
    String,
    URL,
    console: { error() {}, warn() {} },
    document,
    fetch: options.fetch || (() => new Promise(() => {})),
    orderService: service,
    setTimeout: timers.setTimeout.bind(timers),
    structuredClone,
    window,
  };
  vm.runInNewContext(`${source}
    globalThis.__kioskTest = {
      initDOM,
      handleCrossTabUpdate,
      handleRecoveryNoticeAction,
      handleConfirmPaymentClick,
      isOrderAttemptLocked,
      loadMenuProducts,
      recoverPendingOrderAttempt,
      reconcileOrderAttemptWithMenu,
      renderMenu,
      restoreOrderAttempt,
      startKioskDataInitialization,
      updateCrossTabControls,
      getCoordination: () => ({ ...crossTabCoordination }),
      getMenuLoadError: () => menuLoadError,
      getProductsLoaded: () => productsLoaded,
      getRecoveryActionUnavailable: () => recoveryActionUnavailable,
      getState: () => state,
    };
  `, context, { filename: 'customer-kiosk/assets/app.js' });
  context.__kioskTest.initDOM();
  return { api: context.__kioskTest, context, document, service, timers };
}

function activeLockError() {
  const error = new Error('Lock is occupied');
  error.code = 'ORDER_ACTIVE_IN_ANOTHER_TAB';
  error.outcome = 'busy';
  return error;
}

function attemptChangedError() {
  const error = new Error('Attempt changed');
  error.code = 'ORDER_ATTEMPT_CHANGED';
  error.outcome = 'busy';
  return error;
}

test('foreign ownership shows neutral status and a usable check action before lock acquisition', () => {
  const harness = createHarness();
  harness.api.handleCrossTabUpdate();

  const message = harness.document.getElementById('crossTabNoticeText').textContent;
  const action = harness.document.getElementById('btnStartNewSessionFromNotice');
  assert.match(message, /unresolved order belongs to another kiosk session/i);
  assert.doesNotMatch(message, /another tab is still submitting/i);
  assert.equal(action.textContent, 'Check Order Status');
  assert.equal(action.hidden, false);
  assert.equal(action.disabled, false);
  assert.equal(harness.service.recoveryCalls.length, 0);
});

test('an active Web Lock produces the explicit active-submission message', async () => {
  const harness = createHarness({
    recover: async () => { throw activeLockError(); },
  });
  harness.api.handleCrossTabUpdate();

  await harness.api.handleRecoveryNoticeAction();

  const message = harness.document.getElementById('crossTabNoticeText').textContent;
  const action = harness.document.getElementById('btnStartNewSessionFromNotice');
  assert.match(message, /Another tab is still submitting this order/);
  assert.equal(action.textContent, 'Check Order Status');
  assert.equal(action.disabled, false);
  assert.equal(harness.api.getCoordination().recovering, false);
});

test('a user can recheck after contention and the same key and payload are reused', async () => {
  let attempts = 0;
  const original = pendingAttempt();
  const harness = createHarness({
    attempt: original,
    recover: async () => {
      attempts += 1;
      if (attempts === 1) throw activeLockError();
      harness.service.attempt = {
        ...harness.service.attempt,
        state: 'confirmed',
        ownerTabId: TAB_ID,
        order: ORDER,
      };
      return ORDER;
    },
  });
  harness.api.handleCrossTabUpdate();

  await harness.api.handleRecoveryNoticeAction();
  await harness.api.handleRecoveryNoticeAction();

  assert.equal(harness.service.recoveryCalls.length, 2);
  for (const call of harness.service.recoveryCalls) {
    assert.equal(call.attempt.key, original.key);
    assert.deepEqual(call.attempt.payload, original.payload);
  }
  assert.equal(harness.api.getState().currentScreen, 'confirmation');
});

test('ORDER_ATTEMPT_CHANGED with a confirmed latest attempt shows confirmation without another POST', async () => {
  const harness = createHarness({
    recover: async () => {
      harness.service.attempt = {
        ...harness.service.attempt,
        state: 'confirmed',
        ownerTabId: TAB_ID,
        order: ORDER,
      };
      throw attemptChangedError();
    },
  });
  harness.api.handleCrossTabUpdate();

  await harness.api.handleRecoveryNoticeAction();

  assert.equal(harness.api.getState().currentScreen, 'confirmation');
  assert.equal(harness.service.recoveryCalls.length, 1);
  assert.equal(harness.service.createOrderCalls, 0);
});

test('ORDER_ATTEMPT_CHANGED with the same pending attempt enables a fresh safe recheck', async () => {
  let calls = 0;
  const original = pendingAttempt();
  const harness = createHarness({
    attempt: original,
    recover: async () => {
      calls += 1;
      if (calls === 1) throw attemptChangedError();
      harness.service.attempt = {
        ...harness.service.attempt,
        state: 'confirmed',
        ownerTabId: TAB_ID,
        order: ORDER,
      };
      return ORDER;
    },
  });
  harness.api.handleCrossTabUpdate();

  await harness.api.handleRecoveryNoticeAction();
  assert.equal(harness.document.getElementById('btnStartNewSessionFromNotice').disabled, false);
  await harness.api.handleRecoveryNoticeAction();

  assert.equal(calls, 2);
  assert.equal(harness.service.recoveryCalls[1].attempt.key, original.key);
  assert.deepEqual(harness.service.recoveryCalls[1].attempt.payload, original.payload);
  assert.equal(harness.api.getState().currentScreen, 'confirmation');
});

test('a pending attempt with a mismatched fingerprint is blocked without a recheck action', async () => {
  const malformed = pendingAttempt();
  malformed.fingerprint = `${malformed.fingerprint} `;
  const original = structuredClone(malformed);
  const harness = createHarness({
    attempt: malformed,
    recover: async () => {
      throw attemptChangedError();
    },
  });
  harness.api.handleCrossTabUpdate();

  await harness.api.handleRecoveryNoticeAction();

  const notice = harness.document.getElementById('crossTabNoticeText').textContent;
  const action = harness.document.getElementById('btnStartNewSessionFromNotice');
  assert.match(notice, /does not match its integrity fingerprint/i);
  assert.equal(action.hidden, true);
  assert.equal(harness.api.getRecoveryActionUnavailable(), true);
  assert.equal(harness.api.getCoordination().blocked, true);
  assert.equal(harness.service.createOrderCalls, 0);
  assert.deepEqual(harness.service.attempt, original);

  await harness.api.handleRecoveryNoticeAction();
  assert.equal(harness.service.recoveryCalls.length, 1);
  assert.deepEqual(harness.service.attempt, original);
});

test('a pending attempt with changed key or payload remains blocked and cannot be adopted', async () => {
  const harness = createHarness({
    recover: async () => {
      const changedPayload = { ...PAYLOAD, items: [{ product_id: 9, quantity: 1 }] };
      harness.service.attempt = {
        ...pendingAttempt('tab-other', changedPayload),
        key: '65d80fa7-6c2a-4db4-b030-8bdc9f96f613',
      };
      harness.service.attempt.fingerprint = JSON.stringify(changedPayload);
      throw attemptChangedError();
    },
  });
  harness.api.handleCrossTabUpdate();

  await harness.api.handleRecoveryNoticeAction();
  await harness.api.handleRecoveryNoticeAction();

  const message = harness.document.getElementById('crossTabNoticeText').textContent;
  assert.match(message, /saved order changed/i);
  assert.equal(harness.api.getRecoveryActionUnavailable(), true);
  assert.equal(harness.service.recoveryCalls.length, 1);
});

test('malformed pending data remains blocked and is not submitted', async () => {
  const harness = createHarness();
  harness.service.readError = Object.assign(new Error('Malformed pending attempt'), {
    code: 'ORDER_ATTEMPT_INVALID',
  });

  harness.api.handleCrossTabUpdate();
  await harness.api.restoreOrderAttempt();

  assert.equal(harness.service.recoveryCalls.length, 0);
  assert.equal(harness.api.getCoordination().available, false);
  assert.equal(harness.document.getElementById('crossTabNotice').hidden, false);
  assert.equal(harness.document.getElementById('btnStartNewSessionFromNotice').hidden, true);
});

test('recovery starts even if the menu request never settles', async () => {
  const fetchStarted = deferred();
  const harness = createHarness({
    fetch: () => {
      fetchStarted.resolve();
      return new Promise(() => {});
    },
    recover: async () => {
      throw Object.assign(new Error('Unknown outcome'), { outcome: 'unknown' });
    },
  });
  harness.api.handleCrossTabUpdate();

  const tasks = harness.api.startKioskDataInitialization();
  await fetchStarted.promise;
  await tasks.recoveryPromise;

  assert.equal(harness.service.recoveryCalls.length, 1);
  assert.equal(harness.api.getProductsLoaded(), false);
  assert.equal(harness.api.getCoordination().recovering, false);
  assert.equal(harness.document.getElementById('btnStartNewSessionFromNotice').hidden, false);
});

test('recovery can confirm an order while menu loading remains delayed', async () => {
  const fetchStarted = deferred();
  const harness = createHarness({
    fetch: () => {
      fetchStarted.resolve();
      return new Promise(() => {});
    },
  });
  harness.api.handleCrossTabUpdate();

  const tasks = harness.api.startKioskDataInitialization();
  await fetchStarted.promise;
  await tasks.recoveryPromise;

  assert.equal(harness.api.getState().currentScreen, 'confirmation');
  assert.equal(harness.api.getProductsLoaded(), false);
  assert.equal(harness.service.recoveryCalls.length, 1);
});

test('a menu timeout produces a recoverable menu error without changing the pending attempt', async () => {
  const original = pendingAttempt();
  const harness = createHarness({
    attempt: original,
    fetch: () => new Promise(() => {}),
    recover: async () => {
      throw Object.assign(new Error('Unknown outcome'), { outcome: 'unknown' });
    },
  });
  harness.api.handleCrossTabUpdate();
  harness.api.getState().currentScreen = 'menu';

  const tasks = harness.api.startKioskDataInitialization();
  await tasks.recoveryPromise;
  harness.timers.fireAll();
  await tasks.menuPromise;
  harness.api.renderMenu();

  assert.match(harness.api.getMenuLoadError().message, /timed out/i);
  assert.equal(harness.api.getProductsLoaded(), false);
  assert.equal(harness.service.attempt.key, original.key);
  assert.deepEqual(harness.service.attempt.payload, original.payload);
  assert.ok(harness.document.getElementById('productGrid').children.some(
    (child) => child.textContent === 'Retry',
  ));
});

test('concurrent menu retries share one bounded request', async () => {
  const menuResponse = deferred();
  let fetchCount = 0;
  const harness = createHarness({
    attempt: null,
    fetch: () => {
      fetchCount += 1;
      return menuResponse.promise;
    },
  });
  harness.api.handleCrossTabUpdate();

  const firstLoad = harness.api.loadMenuProducts();
  const secondLoad = harness.api.loadMenuProducts();
  assert.equal(firstLoad, secondLoad);
  assert.equal(fetchCount, 1);

  menuResponse.resolve({
    ok: true,
    async json() {
      return {
        status: 'success',
        products: [{
          id: 7,
          name: 'Classic Cheeseburger',
          category: 'Burgers',
          price: '125.00',
          is_available: true,
        }],
      };
    },
  });
  await firstLoad;

  assert.equal(fetchCount, 1);
  assert.equal(harness.api.getProductsLoaded(), true);
});

test('reload with a valid pending attempt starts safe recovery using its saved snapshot', async () => {
  const original = pendingAttempt();
  const harness = createHarness({
    attempt: original,
    recover: async () => {
      throw Object.assign(new Error('Unknown outcome'), { outcome: 'unknown' });
    },
  });
  harness.api.handleCrossTabUpdate();

  await harness.api.restoreOrderAttempt();

  assert.equal(harness.service.recoveryCalls.length, 1);
  assert.equal(harness.service.recoveryCalls[0].attempt.key, original.key);
  assert.deepEqual(harness.service.recoveryCalls[0].attempt.payload, original.payload);
  assert.equal(harness.service.attempt.state, 'pending');
});

test('reload with malformed pending data never creates a replacement order', async () => {
  const harness = createHarness();
  harness.service.readError = new Error('Saved attempt cannot be parsed');

  await harness.api.restoreOrderAttempt();

  assert.equal(harness.service.recoveryCalls.length, 0);
  assert.equal(harness.api.getState().currentScreen, 'welcome');
  assert.equal(harness.api.getCoordination().blocked, true);
});

test('repeated recovery clicks share one in-flight operation', async () => {
  const response = deferred();
  const harness = createHarness({
    recover: () => response.promise,
  });
  harness.api.handleCrossTabUpdate();

  const first = harness.api.recoverPendingOrderAttempt(harness.service.attempt);
  const second = harness.api.recoverPendingOrderAttempt(harness.service.attempt);
  await Promise.resolve();
  assert.equal(harness.service.recoveryCalls.length, 1);

  harness.service.attempt = {
    ...harness.service.attempt,
    state: 'confirmed',
    ownerTabId: TAB_ID,
    order: ORDER,
  };
  response.resolve(ORDER);
  await Promise.all([first, second]);
  assert.equal(harness.api.getCoordination().recovering, false);
});

test('a lock request error clears recovery state and leaves safe recheck available', async () => {
  const harness = createHarness({
    recover: async () => {
      throw Object.assign(new Error('Lock API failed'), {
        code: 'CROSS_TAB_COORDINATION_UNAVAILABLE',
        outcome: 'storage',
      });
    },
  });
  harness.api.handleCrossTabUpdate();

  await harness.api.handleRecoveryNoticeAction();

  assert.equal(harness.api.getCoordination().recovering, false);
  assert.equal(harness.document.getElementById('btnStartNewSessionFromNotice').hidden, false);
  assert.equal(harness.document.getElementById('btnStartNewSessionFromNotice').disabled, false);
});

test('a recovery callback exception clears loading state and does not discard the attempt', async () => {
  const original = pendingAttempt();
  const harness = createHarness({
    attempt: original,
    recover: async () => { throw new Error('Unexpected callback failure'); },
  });
  harness.api.handleCrossTabUpdate();

  await harness.api.handleRecoveryNoticeAction();

  assert.equal(harness.api.getCoordination().recovering, false);
  assert.equal(harness.service.attempt.state, 'pending');
  assert.equal(harness.document.getElementById('btnStartNewSessionFromNotice').hidden, false);
});

test('a session conflict stays blocked without offering recovery for an obsolete session', async () => {
  const harness = createHarness({
    recover: async () => {
      throw Object.assign(new Error('This tab belongs to an older customer session.'), {
        code: 'STALE_ORDER_SESSION',
        outcome: 'busy',
      });
    },
  });
  harness.api.handleCrossTabUpdate();

  await harness.api.handleRecoveryNoticeAction();

  assert.match(harness.document.getElementById('crossTabNoticeText').textContent, /older customer session/i);
  assert.equal(harness.document.getElementById('btnStartNewSessionFromNotice').hidden, true);
  assert.equal(harness.api.getCoordination().blocked, true);
  assert.equal(harness.api.getCoordination().recovering, false);
});

test('a synchronous UI failure clears recovering and does not start a submission', async () => {
  const harness = createHarness();
  harness.api.handleCrossTabUpdate();
  const notice = harness.document.getElementById('crossTabNotice');
  Object.defineProperty(notice, 'hidden', {
    configurable: true,
    set() { throw new Error('Mock UI render failure'); },
  });

  await assert.rejects(
    harness.api.recoverPendingOrderAttempt(harness.service.attempt),
    /Mock UI render failure/,
  );

  assert.equal(harness.api.getCoordination().recovering, false);
  assert.equal(harness.service.recoveryCalls.length, 0);
});

test('UI state distinguishes active recovery, contention, and unresolved recheck', async () => {
  let failWithLock = true;
  const harness = createHarness({
    recover: async () => {
      if (failWithLock) throw activeLockError();
      harness.service.attempt = {
        ...harness.service.attempt,
        state: 'confirmed',
        ownerTabId: TAB_ID,
        order: ORDER,
      };
      return ORDER;
    },
  });
  harness.api.handleCrossTabUpdate();
  const action = harness.document.getElementById('btnStartNewSessionFromNotice');

  await harness.api.handleRecoveryNoticeAction();
  assert.match(harness.document.getElementById('crossTabNoticeText').textContent, /still submitting/i);
  assert.equal(action.disabled, false);
  assert.equal(harness.document.getElementById('btnConfirmPayment').disabled, true);
  assert.equal(harness.document.getElementById('btnStartNewOrder').disabled, true);

  failWithLock = false;
  await harness.api.handleRecoveryNoticeAction();
  assert.equal(harness.document.getElementById('crossTabNotice').hidden, true);
  assert.equal(harness.api.getCoordination().recovering, false);
});

test('without a pending attempt, normal order controls are not cross-tab blocked', () => {
  const harness = createHarness({ attempt: null });
  harness.api.handleCrossTabUpdate();

  assert.equal(harness.api.isOrderAttemptLocked(), false);
  assert.equal(harness.document.getElementById('crossTabNotice').hidden, true);
  assert.equal(harness.document.getElementById('btnStartNewOrder').disabled, false);
  assert.equal(harness.document.getElementById('btnStartNewSessionFromNotice').hidden, true);
  assert.equal(harness.document.radios[0].disabled, false);
});
