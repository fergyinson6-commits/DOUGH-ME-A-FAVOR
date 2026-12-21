const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { before, test } = require('node:test');

globalThis.window = { DMF_API_BASE_URL: 'http://pos.test:3000' };

let OrderService;
let createCollectionActionController;
let formatCollectionOrderLabel;
let filterReadyCollectionOrders;

before(async () => {
  ({ OrderService } = await import('../order-service.js'));
  ({
    createCollectionActionController,
    filterReadyCollectionOrders,
    formatCollectionOrderLabel,
  } = await import('../app.js'));
});

function readyOrder(overrides = {}) {
  return {
    order_number: 'A-ORDER-123',
    display_order_number: '007',
    display_order_date: '2026-12-06',
    order_type: 'DINE_IN',
    order_status: 'READY',
    payment_status: 'PAID',
    created_at: '2026-12-06T08:00:00.000Z',
    ...overrides,
  };
}

test('ready collection filter includes only paid READY orders in FIFO order', () => {
  const first = readyOrder({
    order_number: 'A-FIRST',
    display_order_number: '002',
    created_at: '2026-12-06T07:00:00.000Z',
  });
  const second = readyOrder({
    order_number: 'A-SECOND',
    display_order_number: '003',
    created_at: '2026-12-06T08:00:00.000Z',
  });
  const legacy = readyOrder({
    order_number: 'A-LEGACY',
    display_order_number: null,
    created_at: '2026-12-06T09:00:00.000Z',
  });
  const orders = [
    second,
    readyOrder({ order_status: 'PENDING' }),
    readyOrder({ order_status: 'PREPARING' }),
    readyOrder({ payment_status: 'PENDING' }),
    readyOrder({ order_status: 'COLLECTED' }),
    first,
    legacy,
  ];

  assert.deepEqual(filterReadyCollectionOrders(orders), [first, second, legacy]);
});

test('collection labels distinguish legacy orders without changing numbered labels', () => {
  assert.equal(formatCollectionOrderLabel(readyOrder()), '#007');
  assert.equal(
    formatCollectionOrderLabel(readyOrder({
      order_number: 'A-LEGACY',
      display_order_number: null,
    })),
    'Legacy · A-LEGACY',
  );
});

test('collection service sends the internal identifier, confirmation body, CSRF, and credentials', async () => {
  const originalFetch = globalThis.fetch;
  const requests = [];
  const csrfToken = 'session-csrf-token';
  globalThis.fetch = async (url, options) => {
    requests.push({ url: String(url), options });
    if (String(url).endsWith('/auth/login')) {
      return new Response(JSON.stringify({
        status: 'success',
        staff: { id: 1, role: 'CASHIER' },
        csrfToken,
      }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    return new Response(JSON.stringify({
      status: 'success',
      order: {
        display_order_number: '007',
        order_status: 'COLLECTED',
        collected_at: '2026-12-06T11:00:00.000Z',
      },
    }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  };

  try {
    const service = new OrderService();
    await service.login('cashier1', 'password');
    const result = await service.markOrderCollected('A-ORDER-123');
    const request = requests[1];

    assert.deepEqual(result, {
      display_order_number: '007',
      order_status: 'COLLECTED',
      collected_at: '2026-12-06T11:00:00.000Z',
    });
    assert.equal(
      request.url,
      'http://pos.test:3000/api/cashier/orders/A-ORDER-123/collection',
    );
    assert.equal(request.options.method, 'PATCH');
    assert.equal(request.options.credentials, 'include');
    assert.equal(request.options.headers['Content-Type'], 'application/json');
    assert.equal(request.options.headers['X-CSRF-Token'], csrfToken);
    assert.equal(request.options.headers.Cookie, undefined);
    assert.deepEqual(JSON.parse(request.options.body), {
      cashier_confirms_handed_to_customer: true,
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('collection service accepts a legacy JSON null display number', async () => {
  const originalFetch = globalThis.fetch;
  const csrfToken = 'session-csrf-token';
  globalThis.fetch = async (url) => new Response(JSON.stringify(
    String(url).endsWith('/auth/login')
      ? {
        status: 'success',
        staff: { id: 1, role: 'CASHIER' },
        csrfToken,
      }
      : {
        status: 'success',
        order: {
          display_order_number: null,
          order_status: 'COLLECTED',
          collected_at: '2026-12-06T11:00:00.000Z',
        },
      },
  ), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });

  try {
    const service = new OrderService();
    await service.login('cashier1', 'password');
    assert.deepEqual(await service.markOrderCollected('A-LEGACY'), {
      display_order_number: null,
      order_status: 'COLLECTED',
      collected_at: '2026-12-06T11:00:00.000Z',
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('collection service rejects string null, non-numeric, and malformed confirmations', async () => {
  const originalFetch = globalThis.fetch;
  const csrfToken = 'session-csrf-token';
  let order;
  globalThis.fetch = async (url) => new Response(JSON.stringify(
    String(url).endsWith('/auth/login')
      ? {
        status: 'success',
        staff: { id: 1, role: 'CASHIER' },
        csrfToken,
      }
      : { status: 'success', order },
  ), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });

  try {
    const service = new OrderService();
    await service.login('cashier1', 'password');
    const validTimestamp = '2026-12-06T11:00:00.000Z';
    for (const displayOrderNumber of ['null', 'not-a-number', 7, undefined]) {
      order = {
        display_order_number: displayOrderNumber,
        order_status: 'COLLECTED',
        collected_at: validTimestamp,
      };
      await assert.rejects(
        service.markOrderCollected('A-ORDER-123'),
        /invalid confirmation/i,
      );
    }

    for (const invalidOrder of [
      {
        display_order_number: '007',
        order_status: 'READY',
        collected_at: validTimestamp,
      },
      {
        display_order_number: '007',
        order_status: 'COLLECTED',
        collected_at: 'not-a-timestamp',
      },
      null,
    ]) {
      order = invalidOrder;
      await assert.rejects(
        service.markOrderCollected('A-ORDER-123'),
        /invalid confirmation/i,
      );
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('collection controller does not submit without explicit confirmation', async () => {
  const calls = [];
  const controller = createCollectionActionController({
    markOrderCollected: async (orderNumber) => calls.push(orderNumber),
    refreshOrders: async () => calls.push('refresh'),
    onCollected: () => calls.push('collected'),
    onMessage: () => {},
  });

  assert.equal(await controller.confirm(readyOrder(), false), false);
  assert.deepEqual(calls, []);
});

test('successful collection removes the order and refreshes the dashboard', async () => {
  const calls = [];
  const order = readyOrder();
  const controller = createCollectionActionController({
    markOrderCollected: async (orderNumber) => calls.push(['mark', orderNumber]),
    refreshOrders: async () => calls.push(['refresh']),
    onCollected: (collectedOrder) => calls.push(['collected', collectedOrder.order_number]),
    onMessage: (message, type) => calls.push(['message', message, type]),
  });

  assert.equal(await controller.confirm(order, true), true);
  assert.deepEqual(calls, [
    ['mark', 'A-ORDER-123'],
    ['collected', 'A-ORDER-123'],
    ['message', 'Order #007 marked as collected.', 'success'],
    ['refresh'],
  ]);
});

test('successful legacy collection uses its staff-only identifier in the result message', async () => {
  const calls = [];
  const order = readyOrder({
    order_number: 'A-LEGACY-001',
    display_order_number: null,
  });
  const controller = createCollectionActionController({
    markOrderCollected: async (orderNumber) => calls.push(['mark', orderNumber]),
    refreshOrders: async () => calls.push(['refresh']),
    onCollected: (collectedOrder) => calls.push(['collected', collectedOrder.order_number]),
    onMessage: (message, type) => calls.push(['message', message, type]),
  });

  assert.equal(await controller.confirm(order, true), true);
  assert.deepEqual(calls, [
    ['mark', 'A-LEGACY-001'],
    ['collected', 'A-LEGACY-001'],
    ['message', 'Legacy · A-LEGACY-001 marked as collected.', 'success'],
    ['refresh'],
  ]);
});

test('legacy collection errors use the staff-only legacy label', async () => {
  const calls = [];
  const order = readyOrder({
    order_number: 'A-LEGACY-ERROR',
    display_order_number: null,
  });
  const controller = createCollectionActionController({
    markOrderCollected: async () => {
      throw new Error('Backend unavailable');
    },
    refreshOrders: async () => calls.push('refresh'),
    onCollected: () => calls.push('collected'),
    onMessage: (message, type) => calls.push(['message', message, type]),
  });

  assert.equal(await controller.confirm(order, true), false);
  assert.deepEqual(calls, [
    ['message', 'Unable to mark Legacy · A-LEGACY-ERROR as collected: Backend unavailable', 'error'],
  ]);
});

test('HTTP 409 refreshes the dashboard and reports stale collection eligibility', async () => {
  const calls = [];
  const controller = createCollectionActionController({
    markOrderCollected: async () => {
      const error = new Error('Conflict');
      error.status = 409;
      throw error;
    },
    refreshOrders: async () => calls.push('refresh'),
    onCollected: () => calls.push('collected'),
    onMessage: (message, type) => calls.push(['message', message, type]),
  });

  assert.equal(await controller.confirm(readyOrder(), true), false);
  assert.deepEqual(calls, [
    [
      'message',
      'This order is no longer eligible for collection. The order list will be refreshed.',
      'error',
    ],
    'refresh',
  ]);
});

test('other collection errors leave the order in the queue without a refresh', async () => {
  const calls = [];
  const controller = createCollectionActionController({
    markOrderCollected: async () => {
      throw new Error('Backend unavailable');
    },
    refreshOrders: async () => calls.push('refresh'),
    onCollected: () => calls.push('collected'),
    onMessage: (message, type) => calls.push(['message', message, type]),
  });

  assert.equal(await controller.confirm(readyOrder(), true), false);
  assert.deepEqual(calls, [
    ['message', 'Unable to mark order #007 as collected: Backend unavailable', 'error'],
  ]);
});

test('duplicate collection submissions are blocked while a request is in flight', async () => {
  let releaseRequest;
  let markCount = 0;
  const controller = createCollectionActionController({
    markOrderCollected: () => {
      markCount += 1;
      return new Promise((resolve) => {
        releaseRequest = resolve;
      });
    },
    refreshOrders: async () => {},
    onCollected: () => {},
    onMessage: () => {},
  });

  const firstRequest = controller.confirm(readyOrder(), true);
  assert.equal(controller.requestInProgress, true);
  assert.equal(await controller.confirm(readyOrder(), true), false);
  assert.equal(markCount, 1);
  releaseRequest();
  assert.equal(await firstRequest, true);
  assert.equal(controller.requestInProgress, false);
});

test('Cashier markup keeps collection queue and confirmation separate from payment confirmation', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  const app = fs.readFileSync(path.join(__dirname, '..', 'app.js'), 'utf8');
  const lookup = html.match(/<section id="orderLookupView"[\s\S]*?<section id="paymentStatusView"/)?.[0];
  assert.ok(lookup);
  assert.match(lookup, /Ready for Collection/);
  assert.match(lookup, /id="readyCollectionList"/);
  assert.match(app, /No orders waiting for collection\./);
  assert.match(
    app,
    /function renderReadyCollectionQueue[\s\S]*?formatCollectionOrderLabel\(order\)/,
  );
  assert.match(
    app,
    /function openCollectionConfirmation[\s\S]*?formatCollectionOrderLabel\(order\)/,
  );

  const paymentIndex = html.indexOf('<div id="paymentConfirmDialog"');
  const collectionIndex = html.indexOf('<div id="collectionConfirmDialog"');
  const receiptIndex = html.indexOf('<div id="receiptDialog"');
  assert.ok(paymentIndex >= 0 && paymentIndex < collectionIndex && collectionIndex < receiptIndex);
  const collectionDialog = html.slice(collectionIndex, receiptIndex);
  assert.match(collectionDialog, /Have you physically handed this order to the customer\?/);
});
