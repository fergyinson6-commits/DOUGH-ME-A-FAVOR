const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { before, test } = require('node:test');

globalThis.window = { DMF_API_BASE_URL: 'http://pos.test:3000' };

let canManageStaff;
let canChangeStaffAccess;
let clearStaffPasswordValidity;
let formatSignedInStaff;
let OrderService;
let validateStaffPasswordInput;
let bindPaymentConfirmationDismissHandlers;
let createPaymentAttemptState;
let canAccessCashierView;
let findOrdersByIdentifier;
let filterOrderHistory;
let filterPendingOrders;
let getStaffInitials;
let getVerifiedPaymentRecord;
let createSettledTodayKpiController;
let formatSettledTodayAmount;
let formatSettledTodayBusinessDate;
let settledTodayRefreshDelay;
let getPaymentAttemptForOrder;
let formatLoginError;
let formatAuthClock;
let resolveAuthTheme;
let isVerifiedBackendHealth;
let resolveProductImageSources;
let shouldTriggerCreateOrderShortcut;

before(async () => {
  ({
    canChangeStaffAccess,
    canManageStaff,
    clearStaffPasswordValidity,
    formatSignedInStaff,
    OrderService,
    validateStaffPasswordInput,
  } = await import('../order-service.js'));
  ({
    bindPaymentConfirmationDismissHandlers,
    canAccessCashierView,
    createPaymentAttemptState,
    filterOrderHistory,
    filterPendingOrders,
    getStaffInitials,
    getVerifiedPaymentRecord,
    createSettledTodayKpiController,
    formatSettledTodayAmount,
    formatSettledTodayBusinessDate,
    settledTodayRefreshDelay,
    findOrdersByIdentifier,
    getPaymentAttemptForOrder,
    formatLoginError,
    formatAuthClock,
    resolveAuthTheme,
    isVerifiedBackendHealth,
    resolveProductImageSources,
    shouldTriggerCreateOrderShortcut,
  } = await import('../app.js'));
});

test('F2 creates orders only on the active New Order screen and focus is not editable', () => {
  const button = { tagName: 'BUTTON' };
  const eligible = {
    key: 'F2',
    repeat: false,
    newOrderActive: true,
    createButtonDisabled: false,
    target: button,
    activeElement: button,
  };
  assert.equal(shouldTriggerCreateOrderShortcut(eligible), true);
  assert.equal(shouldTriggerCreateOrderShortcut({ ...eligible, repeat: true }), false);
  assert.equal(shouldTriggerCreateOrderShortcut({ ...eligible, newOrderActive: false }), false);
  assert.equal(shouldTriggerCreateOrderShortcut({ ...eligible, createButtonDisabled: true }), false);
  assert.equal(shouldTriggerCreateOrderShortcut({
    ...eligible,
    activeElement: { tagName: 'INPUT', type: 'text' },
  }), false);
  assert.equal(shouldTriggerCreateOrderShortcut({
    ...eligible,
    target: { tagName: 'SELECT' },
  }), false);
  assert.equal(shouldTriggerCreateOrderShortcut({
    ...eligible,
    activeElement: { isContentEditable: true },
  }), false);
  assert.equal(shouldTriggerCreateOrderShortcut({
    ...eligible,
    activeElement: { tagName: 'INPUT', type: 'radio' },
  }), true);
});

test('role-specific headers preserve signed-in cashier identity, admin identity, date, and logout', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  const header = html.match(/<header class="topbar">([\s\S]*?)<\/header>/)?.[1];
  assert.ok(header);
  assert.doesNotMatch(header, /LIVE ORDERS|demo-indicator|brand-logo|logo-transparent|Dough Me a Favor|Restaurant Administrator|Cashier POS/);
  assert.match(header, /id="todayLabel"/);
  assert.match(header, /id="adminHeaderIdentity"/);
  assert.match(header, /Admin Cashier/);
  assert.match(header, /Operations &amp; payment oversight/);
  const adminHeader = header.match(/<div id="adminHeaderIdentity"[\s\S]*?<\/div>\s*(?=<div id="cashierHeaderIdentity")/)?.[0];
  assert.ok(adminHeader);
  assert.doesNotMatch(adminHeader, /ADMIN · CASHIER|class="staff-role"/);
  assert.match(header, /id="cashierHeaderIdentity"/);
  assert.match(header, /id="cashierInitials"/);
  assert.match(header, /id="currentStaffName"/);
  assert.match(header, /id="currentStaffRole" class="staff-role"/);
  assert.match(header, /id="logoutButton"/);
  const rightArea = header.match(/<div class="topbar-right">([\s\S]*)$/)?.[1];
  assert.ok(rightArea);
  assert.match(rightArea, /class="topbar-info(?:\s|")/);
  assert.match(rightArea, /class="topbar-actions"/);
});

test('cashier initials come from the signed-in display name', () => {
  assert.equal(getStaffInitials('Taylor Morgan'), 'TM');
  assert.equal(getStaffInitials('Ari'), 'AR');
  assert.equal(getStaffInitials('  Jordan Alex Rivera  '), 'JR');
  assert.equal(getStaffInitials('  '), '');
});

test('payment record display accepts only a real paid transaction', () => {
  const validPayment = {
    payment_status: 'PAID',
    payment_method: 'GCASH',
    amount: '320.00',
  };
  const order = {
    payment_status: 'PAID',
    payment_history: [
      { payment_status: 'PENDING', payment_method: 'CASH', amount: '320.00' },
      validPayment,
    ],
  };

  assert.equal(getVerifiedPaymentRecord(order), validPayment);
  assert.equal(getVerifiedPaymentRecord({ ...order, payment_status: 'PENDING' }), null);
  assert.equal(getVerifiedPaymentRecord({
    payment_status: 'PAID',
    payment_history: [{ ...validPayment, amount: 'not-an-amount' }],
  }), null);
  assert.equal(getVerifiedPaymentRecord({
    payment_status: 'PAID',
    payment_history: [{ ...validPayment, payment_method: 'OTHER' }],
  }), null);
});

test('order lookup and payment record UI keep their existing controls accessible', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  const lookupForm = html.match(/<form id="orderSearchForm"[\s\S]*?<\/form>/)?.[0];
  assert.ok(lookupForm);
  assert.match(lookupForm, /role="search"/);
  assert.match(lookupForm, /id="orderSearchInput"/);
  assert.match(lookupForm, /type="submit"/);
  assert.match(lookupForm, /Find order/);

  const paymentRecordDialog = html.match(/<div id="paymentRecordDialog"[\s\S]*?<\/section>\s*<\/div>/)?.[0];
  assert.ok(paymentRecordDialog);
  assert.match(paymentRecordDialog, /role="dialog"/);
  assert.match(paymentRecordDialog, /aria-modal="true"/);
  assert.match(paymentRecordDialog, /id="paymentRecordMessage"/);
  assert.match(paymentRecordDialog, /id="paymentRecordCloseButton"/);
  assert.match(paymentRecordDialog, /id="paymentRecordHistory"/);
  assert.doesNotMatch(paymentRecordDialog, /Confirm payment|Record payment/);
  assert.match(html, /id="historySyncToast"[^>]*role="status"/);
});

test('only Admins can open the payment-record dialog from order history', () => {
  const app = fs.readFileSync(path.join(__dirname, '..', 'app.js'), 'utf8');
  const historyRenderer = app.slice(
    app.indexOf('function renderHistory('),
    app.indexOf('function makeHistoryTypeIcon('),
  );
  const paymentRecordHandler = app.slice(
    app.indexOf('async function openPaymentRecord('),
    app.indexOf('function closePaymentRecord('),
  );
  const paymentRecordRenderer = app.slice(
    app.indexOf('function renderPaymentRecord('),
    app.indexOf('async function openPaymentRecord('),
  );

  assert.match(historyRenderer, /if \(canManageStaff\(currentStaff\)\) \{\s*void openPaymentRecord/);
  assert.match(historyRenderer, /else \{\s*openHistoricalOrder/);
  assert.match(paymentRecordHandler, /if \(!canManageStaff\(currentStaff\)\) return;/);
  assert.match(paymentRecordHandler, /orderService\.getAdminPaymentRecord/);
  assert.doesNotMatch(paymentRecordHandler, /orderService\.findOrder/);
  assert.match(paymentRecordRenderer, /paymentHistory\.replaceChildren\(renderPaymentHistory\(order\)\)/);
});

test('header aligns session controls to the right without reserved branding space', () => {
  const css = fs.readFileSync(path.join(__dirname, '..', 'styles.css'), 'utf8');
  const topbar = css.match(/\.topbar \{([\s\S]*?)\n\}/)?.[1];
  assert.ok(topbar);
  assert.match(topbar, /display: flex/);
  assert.match(topbar, /justify-content: flex-end/);
  assert.match(css, /\.topbar-right \{[\s\S]*?display: flex;[\s\S]*?width: 100%;[\s\S]*?justify-content: space-between/);
  assert.match(css, /\.topbar-info \{[\s\S]*?display: flex/);
  assert.match(css, /min-height: 64px/);
  assert.match(css, /@media \(max-width: 1023px\) \{[\s\S]*?\.topbar \{ padding-inline: 20px; \}/);
  assert.match(css, /@media \(max-width: 760px\) \{[\s\S]*?\.topbar-right \{[\s\S]*?width: 100%;[\s\S]*?justify-content: space-between/);
  assert.match(css, /@media \(max-width: 420px\) \{[\s\S]*?\.topbar-info \{ flex: 1; \}/);
  assert.doesNotMatch(css, /\.brand-logo|\.brand-mark|grid-template-areas: "brand|padding-left: calc\(252px/);
});

test('all seeded menu variants reuse the Customer Kiosk product image mappings', () => {
  const kioskSource = fs.readFileSync(path.join(__dirname, '..', '..', 'customer-kiosk', 'assets', 'app.js'), 'utf8');
  const kioskMappingSource = kioskSource.match(/const PRODUCT_IMAGES = \{([\s\S]*?)\n\};/)?.[1];
  assert.ok(kioskMappingSource);
  const kioskMappings = Object.fromEntries(
    [...kioskMappingSource.matchAll(/'([^']+)': '([^']+)'/g)]
      .map(([, key, imagePath]) => [key, imagePath]),
  );
  const products = [
    ['Cheese Pizza (Slice)', 'Pizza', 'cheese-pizza.png'],
    ['Cheese Pizza (Whole)', 'Pizza', 'cheese-pizza.png'],
    ['Pepperoni Pizza (Slice)', 'Pizza', 'pepperoni-pizza.png'],
    ['Pepperoni Pizza (Whole)', 'Pizza', 'pepperoni-pizza.png'],
    ['Hawaiian Pizza (Slice)', 'Pizza', 'hawaiian-pizza.png'],
    ['Hawaiian Pizza (Whole)', 'Pizza', 'hawaiian-pizza.png'],
    ['All-Meat Pizza (Slice)', 'Pizza', 'all-meat-pizza.png'],
    ['All-Meat Pizza (Whole)', 'Pizza', 'all-meat-pizza.png'],
    ['Regular Fries', 'Fries', 'regular-fries.png'],
    ['Cheese Fries', 'Fries', 'cheese-fries.png'],
    ['Bacon Cheese Fries', 'Fries', 'bacon-cheese-fries.png'],
    ['Classic Cheeseburger', 'Burgers', 'classic-cheeseburger.png'],
    ['Double Cheeseburger', 'Burgers', 'double-cheeseburger.png'],
    ['Crispy Chicken Burger', 'Burgers', 'crispy-chicken-burger.png'],
    ['Soft Drink', 'Drinks', 'soft-drinks.png'],
    ['Iced Tea', 'Drinks', 'ice-tea.png'],
    ['Lemonade', 'Drinks', 'lemonade.png'],
    ['Water', 'Drinks', 'water-gulaman.png'],
    ['Burger Combo', 'Combos', 'burger-combo.png'],
    ['Barkada Combo - Choose 2 Whole Pizzas', 'Combos', 'barkada-combo.png'],
  ];

  assert.equal(products.length, 20);
  products.forEach(([name, category, filename]) => {
    const pizzaMatch = name.match(/^(.*?)\s+\((Slice|Whole)\)$/);
    const imageName = category === 'Combos' && name.startsWith('Barkada Combo')
      ? 'Barkada Combo'
      : (pizzaMatch ? pizzaMatch[1] : name);
    const variation = pizzaMatch?.[2] || 'default';
    const kioskPath = kioskMappings[`${imageName}|${variation}`];
    assert.equal(kioskPath, `../assets/product-images/transparent/${filename}`);
    const sources = resolveProductImageSources({ name, category, image_url: null });
    assert.equal(sources.length, 1);
    assert.ok(new URL(sources[0]).pathname.endsWith(`/assets/product-images/transparent/${filename}`));
    assert.ok(fs.existsSync(path.join(__dirname, '..', '..', 'assets', 'product-images', 'transparent', filename)));
  });
});

test('product images prefer API URLs and fall back to the mapped Kiosk image', () => {
  const sources = resolveProductImageSources({
    name: 'Soft Drink',
    category: 'Drinks',
    image_url: 'images/soft-drink.png',
  });
  assert.equal(sources[0], 'http://pos.test:3000/images/soft-drink.png');
  assert.ok(sources[1].endsWith('/assets/product-images/transparent/soft-drinks.png'));
  assert.deepEqual(resolveProductImageSources({
    name: 'Unmapped Product',
    category: 'Other',
    image_url: null,
  }), []);
});

test('formats Settled Today as pesos without losing decimal precision', () => {
  assert.equal(formatSettledTodayAmount('12345678901234567890.07'), '₱12,345,678,901,234,567,890.07');
  assert.throws(() => formatSettledTodayAmount('12.3'), /invalid/);
});

test('formats the Settled Today business date for the Manila timezone', () => {
  assert.equal(formatSettledTodayBusinessDate('2026-12-07'), 'Dec 7, 2026 · Asia/Manila');
  assert.throws(() => formatSettledTodayBusinessDate('2026-02-30'), /invalid business date/i);
});

test('schedules Settled Today from the backend-provided Manila midnight instant', () => {
  const refreshAt = '2026-11-30T16:00:00.000Z';
  assert.equal(
    settledTodayRefreshDelay(refreshAt, Date.parse('2026-11-30T15:00:00.000Z')),
    60 * 60 * 1000,
  );
});

test('Settled Today controller renders totals and schedules the next refresh after success', async () => {
  const scheduled = [];
  const rendered = [];
  const refreshAt = '2026-11-30T16:00:00.000Z';
  const controller = createSettledTodayKpiController({
    getMetrics: async () => ({
      settled_today: '1234.50',
      business_date: '2026-11-30',
      next_refresh_at: refreshAt,
    }),
    render: (view) => rendered.push(view),
    setTimeoutFn: (callback, delay) => {
      scheduled.push({ callback, delay });
      return scheduled.length;
    },
    clearTimeoutFn: () => {},
    now: () => Date.parse('2026-11-30T15:00:00.000Z'),
  });

  assert.equal(await controller.refresh(), true);
  assert.deepEqual(rendered[0], {
    amount: '₱1,234.50',
    businessDate: 'Nov 30, 2026 · Asia/Manila',
  });
  assert.equal(scheduled[0].delay, 60 * 60 * 1000);
});

test('Settled Today controller shows unavailable and retries after a failed request', async () => {
  const scheduled = [];
  const rendered = [];
  const errors = [];
  const controller = createSettledTodayKpiController({
    getMetrics: async () => { throw new Error('Metrics unavailable.'); },
    render: (view) => rendered.push(view),
    onError: (error) => errors.push(error),
    setTimeoutFn: (callback, delay) => {
      scheduled.push({ callback, delay });
      return scheduled.length;
    },
    clearTimeoutFn: () => {},
  });

  assert.equal(await controller.refresh(), false);
  assert.deepEqual(rendered[0], {
    amount: 'Unavailable',
    businessDate: 'Settled payment total is unavailable.',
  });
  assert.equal(errors[0].message, 'Metrics unavailable.');
  assert.equal(scheduled[0].delay, 60_000);
});

function response(status, body, contentType = 'application/json; charset=utf-8', headers = {}) {
  const text = typeof body === 'string' ? body : JSON.stringify(body);
  let textReads = 0;
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: {
      get(name) {
        const normalizedName = name.toLowerCase();
        if (normalizedName === 'content-type') return contentType;
        return headers[normalizedName] ?? null;
      },
    },
    async text() {
      textReads += 1;
      return text;
    },
    get textReads() { return textReads; },
  };
}

test('login rate-limit message uses the server-provided retry duration', () => {
    assert.equal(
      formatLoginError({ status: 429, retryAfter: 10, message: 'Too many login attempts.' }),
      'Too many login attempts. Please try again in 10 seconds.',
    );
});

test('login portal clock, theme preference, and backend status require verified values', () => {
  assert.equal(
    formatAuthClock(new Date(2026, 10, 29, 23, 45, 58)),
    'SUN, NOV 29 · 23:45:58',
  );
  assert.equal(resolveAuthTheme('light'), 'light');
  assert.equal(resolveAuthTheme('invalid'), 'dark');
  assert.equal(isVerifiedBackendHealth({ ok: true }, { status: 'success' }), true);
  assert.equal(isVerifiedBackendHealth({ ok: true }, { status: 'error' }), false);
  assert.equal(isVerifiedBackendHealth({ ok: false }, { status: 'success' }), false);
});

test('login portal provides responsive theme and truthful status controls', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  const css = fs.readFileSync(path.join(__dirname, '..', 'styles.css'), 'utf8');
  assert.match(html, /id="authSystemClock"/);
  assert.match(html, /id="themeToggleButton"/);
  assert.match(html, /id="stationConnectivityIndicator"/);
  assert.match(html, /id="backendStatusText"/);
  assert.doesNotMatch(html, /Cloud Sync Active|Tap employee RFID|POS 01|Front Counter|Store #\d+|v\d+\.\d+/);
  assert.match(css, /#authView\[data-theme="dark"\]/);
  assert.match(css, /@media \(max-width: 760px\)/);
  assert.match(css, /@media \(max-width: 480px\)/);
});

test('login service exposes the Retry-After header for rate-limited responses', async (t) => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async () => response(
      429,
      { status: 'error', message: 'Too many login attempts. Please try again later.' },
      undefined,
      { 'retry-after': '10' },
    );
    t.after(() => { globalThis.fetch = originalFetch; });

    const service = new OrderService();
    await assert.rejects(
      service.login('cashier.one', 'test-only-password'),
      (error) => error.status === 429 && error.retryAfter === 10,
    );
});

function paidCashResponseBody() {
  return {
    status: 'success',
    order: {
      id: 12,
      order_number: 'A-12',
      order_type: 'DINE_IN',
      order_status: 'PENDING',
      payment_status: 'PAID',
      payment_method: 'CASH',
      subtotal: '59.00',
      total_amount: '59.00',
      created_at: '2026-01-01T10:00:00.000Z',
      updated_at: '2026-01-01T10:01:00.000Z',
      items: [],
    },
    payment: {
      id: 31,
      order_id: 12,
      payment_method: 'CASH',
      amount: '59.00',
      payment_status: 'PAID',
      reference_number: null,
      paid_at: '2026-01-01T10:01:00.000Z',
      created_at: '2026-01-01T10:01:00.000Z',
      amount_received: '70.00',
      change_amount: '11.00',
      recorded_by_staff_user_id: 8,
    },
  };
}

function eventTarget() {
  const listeners = new Map();
  return {
    hidden: false,
    addEventListener(type, listener) {
      listeners.set(type, listener);
    },
    dispatch(type, event = {}) {
      const listener = listeners.get(type);
      if (listener) {
        listener({
          currentTarget: this,
          target: this,
          ...event,
        });
      }
    },
  };
}

function staff(overrides = {}) {
  return {
    id: 8,
    username: 'cashier.one',
    display_name: 'Cashier One',
    role: 'CASHIER',
    is_active: true,
    password_hash: 'must-not-be-returned',
    session_token: 'must-not-be-returned',
    ...overrides,
  };
}

test('staff management access is limited to authenticated ADMIN role', () => {
  assert.equal(canManageStaff({ role: 'ADMIN' }), true);
  assert.equal(canManageStaff({ role: 'CASHIER' }), false);
  assert.equal(canManageStaff({ role: 'KITCHEN' }), false);
  assert.equal(canManageStaff(null), false);
});

test('staff management offers CASHIER and KITCHEN while preventing ADMIN assignment', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  const app = fs.readFileSync(path.join(__dirname, '..', 'app.js'), 'utf8');
  const roleOptions = html.match(/<select id="newStaffRole"[^>]*>([\s\S]*?)<\/select>/)?.[1];

  assert.ok(roleOptions);
  assert.match(roleOptions, /value="CASHIER"/);
  assert.match(roleOptions, /value="KITCHEN">Kitchen Staff/);
  assert.doesNotMatch(roleOptions, /value="ADMIN"/);
  assert.match(app, /const roleOptions = member\.role === 'ADMIN'/);
  assert.match(app, /option\.disabled = value === 'ADMIN'/);
  assert.match(app, /\['KITCHEN', 'Kitchen Staff'\]/);
});

test('role-based navigation exposes POS screens to both roles and staff management to admins only', () => {
  const admin = { id: 2, role: 'ADMIN' };
  const cashier = { id: 8, role: 'CASHIER' };

  assert.equal(canAccessCashierView('administration', admin), true);
  assert.equal(canAccessCashierView('administration', cashier), false);
  for (const view of ['new-order', 'order-lookup', 'payment-status', 'order-history']) {
    assert.equal(canAccessCashierView(view, admin), true);
    assert.equal(canAccessCashierView(view, cashier), true);
  }
  assert.equal(canAccessCashierView('order-lookup', cashier), true);
  assert.equal(canAccessCashierView('order-history', cashier), true);
  assert.equal(canAccessCashierView('unknown', admin), false);

  const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  const app = fs.readFileSync(path.join(__dirname, '..', 'app.js'), 'utf8');
  for (const view of ['new-order', 'order-lookup', 'payment-status', 'order-history', 'administration']) {
    assert.match(html, new RegExp(`data-view-panel="${view}"`));
    assert.match(html, new RegExp(`data-view-target="${view}"`));
  }
  assert.match(html, /id="administrationNavigation"[^>]*hidden/);
  assert.doesNotMatch(html, /Signed in as/);
  assert.match(app, /const isAdmin = canManageStaff\(staff\)/);
  assert.match(app, /#adminHeaderIdentity'\)\.hidden = !isAdmin/);
  assert.match(app, /#cashierHeaderIdentity'\)\.hidden = isAdmin/);
  assert.match(app, /setText\('#currentStaffRole', staff\.role\)/);
  assert.match(app, /setText\('#cashierInitials', getStaffInitials\(staff\.display_name\)\)/);
  const lookup = html.slice(html.indexOf('id="orderLookupView"'), html.indexOf('id="paymentStatusView"'));
  assert.doesNotMatch(lookup, /settledTodayAmount|Settled Today|Today's sales/);
});

test('Cashier order status stays available while complete payment history uses the Admin endpoint', async (t) => {
  const originalFetch = globalThis.fetch;
  const requests = [];
  const ordinaryOrder = {
    order_number: 'A-12',
    order_type: 'DINE_IN',
    order_status: 'PENDING',
    payment_status: 'PAID',
    payment_method: 'CASH',
    subtotal: '59.00',
    total_amount: '59.00',
    created_at: '2026-01-01T10:00:00.000Z',
    items: [],
  };
  const paymentHistory = [{
    id: 31,
    order_id: 12,
    payment_method: 'CASH',
    amount: '59.00',
    payment_status: 'PAID',
    reference_number: null,
    paid_at: '2026-01-01T10:01:00.000Z',
    created_at: '2026-01-01T10:01:00.000Z',
    amount_received: '70.00',
    change_amount: '11.00',
    recorded_by_staff_user_id: 8,
  }];
  globalThis.fetch = async (url, options = {}) => {
    requests.push({ url, options });
    if (url.endsWith('/auth/login')) {
      return response(200, {
        status: 'success',
        staff: { role: 'ADMIN' },
        csrfToken: 'test-csrf-token',
      });
    }
    if (url.endsWith('/admin/payment-records/A-12')) {
      return response(200, {
        status: 'success',
        order: { ...ordinaryOrder, payment_history: paymentHistory },
      });
    }
    return response(200, { status: 'success', order: ordinaryOrder });
  };
  t.after(() => { globalThis.fetch = originalFetch; });

  const service = new OrderService();
  await service.login('admin', 'test-only-password');
  const order = await service.findOrder('A-12');
  assert.equal(order.payment_status, 'PAID');
  assert.equal(Object.hasOwn(order, 'payment_history'), false);

  const record = await service.getAdminPaymentRecord(' a-12 ');
  assert.equal(record.payment_history.length, 1);
  assert.equal(record.payment_history[0].amount_received, '70.00');
  assert.equal(requests[1].url, 'http://pos.test:3000/api/orders/A-12');
  assert.equal(requests[1].options.credentials, 'include');
  assert.equal(requests[2].url, 'http://pos.test:3000/api/admin/payment-records/A-12');
  assert.equal(requests[2].options.credentials, 'include');
});

test('order lookup and payment status use responsive live-data workspaces', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  const styles = fs.readFileSync(path.join(__dirname, '..', 'styles.css'), 'utf8');
  const lookup = html.slice(html.indexOf('id="orderLookupView"'), html.indexOf('id="paymentStatusView"'));
  const payment = html.slice(html.indexOf('id="paymentStatusView"'), html.indexOf('id="orderHistoryView"'));

  assert.match(lookup, /class="workspace lookup-workspace"/);
  assert.match(lookup, /class="panel order-panel"/);
  assert.match(lookup, /class="panel pending-queue pending-queue-panel"/);
  assert.match(lookup, /id="orderSearchForm"/);
  assert.match(lookup, /id="pendingOrderList"/);
  assert.match(payment, /class="payment-workspace"/);
  assert.match(payment, /class="panel payment-summary-panel"/);
  assert.match(payment, /class="panel payment-record-panel"/);
  assert.match(payment, /id="paymentForm" class="payment-form" hidden/);
  assert.match(styles, /\.pending-queue-panel \.pending-order-list\s*\{[^}]*max-height:\s*none/s);
  assert.match(styles, /grid-template-columns:\s*repeat\(2,\s*minmax\(0,\s*1fr\)\)/);
  assert.match(styles, /grid-template-columns:\s*repeat\(3,\s*minmax\(0,\s*1fr\)\)/);
  assert.match(styles, /\.payment-summary-panel\s*\{\s*grid-column:\s*span 7;/);
  assert.match(styles, /\.payment-record-panel\s*\{\s*grid-column:\s*span 5;/);
  assert.match(styles, /@media \(max-width: 900px\)[\s\S]*?\.payment-workspace \{\s*grid-template-columns:\s*minmax\(0,\s*1fr\)/);
});

test('order lookup resolves public daily numbers and keeps duplicate dates selectable', () => {
  const orders = [
    { order_number: 'A-FIRST', display_order_number: '001', display_order_date: '2026-11-27' },
    { order_number: 'A-SECOND', display_order_number: '001', display_order_date: '2026-11-28' },
    { order_number: 'A-THIRD', display_order_number: '002', display_order_date: '2026-11-28' },
  ];

  assert.deepEqual(findOrdersByIdentifier(orders, '#001'), orders.slice(0, 2));
  assert.deepEqual(findOrdersByIdentifier(orders, ' a-second '), [orders[1]]);
  assert.deepEqual(findOrdersByIdentifier(orders, '999'), []);
});

test('order history searches displayed numbers and filters by real status and type', () => {
  const orders = [
    {
      order_number: 'A-PENDING',
      display_order_number: '001',
      display_order_date: '2026-11-28',
      created_at: '2026-11-28T07:00:00.000Z',
      payment_status: 'PENDING',
      order_type: 'TAKE_OUT',
    },
    {
      order_number: 'A-PAID',
      display_order_number: '001',
      display_order_date: '2026-11-27',
      created_at: '2026-11-27T07:00:00.000Z',
      payment_status: 'PAID',
      order_type: 'DINE_IN',
    },
  ];

  assert.deepEqual(
    filterOrderHistory(orders, {
      query: '001',
      paymentStatus: 'PENDING',
      orderType: 'TAKE_OUT',
    }),
    [orders[0]],
  );
  assert.deepEqual(
    filterOrderHistory(orders, { query: '2026-11-27', paymentStatus: 'PAID' }),
    [orders[1]],
  );
});

test('pending queue filters out settled orders and filters Dine In and Takeout', () => {
  const orders = [
    {
      order_number: 'A-DINE',
      order_type: 'DINE_IN',
      payment_status: 'PENDING',
      created_at: '2026-11-28T10:00:00.000Z',
    },
    {
      order_number: 'A-TAKEOUT',
      order_type: 'TAKE_OUT',
      payment_status: 'PENDING',
      created_at: '2026-11-28T11:00:00.000Z',
    },
    {
      order_number: 'A-PAID',
      order_type: 'DINE_IN',
      payment_status: 'PAID',
      created_at: '2026-11-28T12:00:00.000Z',
    },
  ];

  assert.deepEqual(
    filterPendingOrders(orders).map((order) => order.order_number),
    ['A-TAKEOUT', 'A-DINE'],
  );
  assert.deepEqual(
    filterPendingOrders(orders, 'DINE_IN').map((order) => order.order_number),
    ['A-DINE'],
  );
  assert.deepEqual(
    filterPendingOrders(orders, 'TAKE_OUT').map((order) => order.order_number),
    ['A-TAKEOUT'],
  );
});

test('ADMIN cannot change their own role or active status from staff management', () => {
  const admin = { id: 2, role: 'ADMIN' };
  assert.equal(canChangeStaffAccess(admin, { id: 2, role: 'ADMIN' }), false);
  assert.equal(canChangeStaffAccess(admin, { id: 3, role: 'CASHIER' }), true);
  assert.equal(canChangeStaffAccess({ id: 3, role: 'CASHIER' }, { id: 3, role: 'CASHIER' }), false);
});

test('signed-in header shows display name and role but not username for every staff role', () => {
  for (const role of ['ADMIN', 'CASHIER', 'KITCHEN']) {
    const header = formatSignedInStaff({
      display_name: 'Sarah Olivar',
      username: 'test_cashier',
      role,
    });
    assert.equal(header, `Sarah Olivar · ${role}`);
    assert.equal(header.includes('test_cashier'), false);
  }
});

test('invalid initial password gets a validation error', () => {
  const input = {
    value: 'short',
    validityMessage: '',
    setCustomValidity(message) { this.validityMessage = message; },
  };
  assert.equal(validateStaffPasswordInput(input), false);
  assert.equal(input.validityMessage, 'Password must be 12–72 UTF-8 bytes.');
});

test('editing the initial password clears stale custom validity', () => {
  const input = {
    value: 'short',
    validityMessage: '',
    setCustomValidity(message) { this.validityMessage = message; },
  };
  validateStaffPasswordInput(input);
  input.value = 'valid-password';
  clearStaffPasswordValidity(input);
  assert.equal(input.validityMessage, '');
});

test('a valid initial password passes submission validation', () => {
  const input = {
    value: 'valid-password',
    validityMessage: '',
    setCustomValidity(message) { this.validityMessage = message; },
  };
  assert.equal(validateStaffPasswordInput(input), true);
  assert.equal(input.validityMessage, '');
});

test('passwords outside 12–72 UTF-8 bytes remain invalid', () => {
  const input = {
    value: 'é'.repeat(37),
    validityMessage: '',
    setCustomValidity(message) { this.validityMessage = message; },
  };
  assert.equal(validateStaffPasswordInput(input), false);
  assert.equal(input.validityMessage, 'Password must be 12–72 UTF-8 bytes.');
  input.value = 'a'.repeat(73);
  assert.equal(validateStaffPasswordInput(input), false);
});

test('loads staff from GET endpoint and strips sensitive fields', async (t) => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, options = {}) => {
    calls.push({ url, options });
    if (url.endsWith('/auth/login')) {
      return response(200, { status: 'success', staff: { role: 'ADMIN' }, csrfToken: 'test-csrf-token' });
    }
    return response(200, {
      status: 'success',
      staff: [staff(), staff({
        id: 9,
        username: 'kitchen.one',
        display_name: 'Kitchen One',
        role: 'KITCHEN',
      })],
    });
  };
  t.after(() => { globalThis.fetch = originalFetch; });

  const service = new OrderService();
  await service.login('admin', 'test-only-password');
  const accounts = await service.getStaff();

  assert.equal(calls[1].url, 'http://pos.test:3000/api/admin/staff');
  assert.equal(calls[1].options.credentials, 'include');
  assert.deepEqual(accounts, [
    {
      id: 8,
      username: 'cashier.one',
      display_name: 'Cashier One',
      role: 'CASHIER',
      is_active: true,
    },
    {
      id: 9,
      username: 'kitchen.one',
      display_name: 'Kitchen One',
      role: 'KITCHEN',
      is_active: true,
    },
  ]);
});

test('creates Kitchen staff with the backend POST payload', async (t) => {
  const originalFetch = globalThis.fetch;
  let request;
  globalThis.fetch = async (url, options = {}) => {
    if (url.endsWith('/auth/login')) {
      return response(200, { status: 'success', staff: { role: 'ADMIN' }, csrfToken: 'test-csrf-token' });
    }
    request = { url, options };
    return response(201, { status: 'success', staff: staff({ id: 9 }) });
  };
  t.after(() => { globalThis.fetch = originalFetch; });

  const service = new OrderService();
  await service.login('admin', 'test-only-password');
  const created = await service.createStaff({
    username: 'new.kitchen',
    display_name: 'New Kitchen Staff',
    password: 'valid-initial-password',
    role: 'KITCHEN',
  });

  assert.equal(request.url, 'http://pos.test:3000/api/admin/staff');
  assert.equal(request.options.method, 'POST');
  assert.deepEqual(JSON.parse(request.options.body), {
    username: 'new.kitchen',
    display_name: 'New Kitchen Staff',
    password: 'valid-initial-password',
    role: 'KITCHEN',
  });
  assert.equal(created.id, 9);
  assert.equal('password_hash' in created, false);
});

test('patches supported display-name, role, and activation fields', async (t) => {
  const originalFetch = globalThis.fetch;
  const requests = [];
  globalThis.fetch = async (url, options = {}) => {
    if (url.endsWith('/auth/login')) {
      return response(200, { status: 'success', staff: { role: 'ADMIN' }, csrfToken: 'test-csrf-token' });
    }
    requests.push({ url, options });
    return response(200, { status: 'success', staff: staff({ is_active: false }) });
  };
  t.after(() => { globalThis.fetch = originalFetch; });

  const service = new OrderService();
  await service.login('admin', 'test-only-password');
  await service.updateStaff(8, { display_name: 'Updated Name' });
  await service.updateStaff(8, { role: 'KITCHEN' });
  await service.updateStaff(8, { is_active: false });

  assert.equal(requests[0].url, 'http://pos.test:3000/api/admin/staff/8');
  assert.equal(requests[0].options.method, 'PATCH');
  assert.deepEqual(JSON.parse(requests[0].options.body), { display_name: 'Updated Name' });
  assert.deepEqual(JSON.parse(requests[1].options.body), { role: 'KITCHEN' });
  assert.deepEqual(JSON.parse(requests[2].options.body), { is_active: false });
  assert.equal(requests[2].options.headers['X-CSRF-Token'], 'test-csrf-token');
});

test('rejects unsupported PATCH fields before sending a request', async () => {
  const service = new OrderService();
  await assert.rejects(
    service.updateStaff(8, { password: 'not-supported' }),
    /valid staff account changes/,
  );
  await assert.rejects(
    service.createStaff({
      username: 'cashier',
      display_name: 'Cashier',
      password: 'short',
      role: 'CASHIER',
    }),
    /Password must be 12–72 bytes/,
  );
});

test('staff creation reports the specific invalid field before sending a request', async () => {
  const service = new OrderService();
  const valid = {
    username: 'cashier.new',
    display_name: 'Cashier New',
    password: 'valid-initial-password',
    role: 'CASHIER',
  };
  await assert.rejects(
    service.createStaff({ ...valid, username: 'x' }),
    /Username must be 3–64 characters/,
  );
  await assert.rejects(
    service.createStaff({ ...valid, display_name: ' ' }),
    /Display name is required/,
  );
  await assert.rejects(
    service.createStaff({ ...valid, password: 'short' }),
    /Password must be 12–72 bytes/,
  );
  await assert.rejects(
    service.createStaff({ ...valid, password: 'a'.repeat(73) }),
    /Password must be 12–72 bytes/,
  );
  await assert.rejects(
    service.createStaff({ ...valid, role: 'ADMIN' }),
    /Choose either Cashier or Kitchen Staff/,
  );
});

test('staff service rejects ADMIN and unsupported roles for account creation and role updates', async () => {
  const service = new OrderService();
  for (const role of ['ADMIN', 'SUPERVISOR']) {
    await assert.rejects(
      service.createStaff({
        username: 'cashier.new',
        display_name: 'Cashier New',
        password: 'valid-initial-password',
        role,
      }),
      /Choose either Cashier or Kitchen Staff/,
    );
    await assert.rejects(
      service.updateStaff(8, { role }),
      /valid staff account changes/,
    );
  }
});

test('preserves unauthorized API responses for the UI to handle', async (t) => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => response(401, { status: 'error', message: 'Authentication required.' });
  t.after(() => { globalThis.fetch = originalFetch; });

  const service = new OrderService();
  await assert.rejects(service.getStaff(), (error) => error.status === 401);
});

test('reports staff API failures without exposing response payload secrets', async (t) => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => response(500, {
    status: 'error',
    message: 'Staff service unavailable.',
    password_hash: 'must-not-be-shown',
  });
  t.after(() => { globalThis.fetch = originalFetch; });

  const service = new OrderService();
  await assert.rejects(service.getStaff(), (error) => {
    assert.equal(error.status, 500);
    assert.equal(error.message, 'Staff service unavailable.');
    assert.equal(error.message.includes('must-not-be-shown'), false);
    return true;
  });
});

test('loads Settled Today metrics through the authenticated API client', async (t) => {
  const originalFetch = globalThis.fetch;
  let request;
  globalThis.fetch = async (url, options) => {
    request = { url, options };
    return response(200, {
      status: 'success',
      settled_today: '123456789012345.67',
      business_date: '2026-11-30',
      next_refresh_at: '2026-11-30T16:00:00.000Z',
    });
  };
  t.after(() => { globalThis.fetch = originalFetch; });

  const metrics = await new OrderService().getCashierMetrics();
  assert.equal(request.url, 'http://pos.test:3000/api/cashier/metrics');
  assert.equal(request.options.credentials, 'include');
  assert.equal(metrics.settled_today, '123456789012345.67');
  assert.equal(metrics.business_date, '2026-11-30');
  assert.equal(metrics.next_refresh_at, '2026-11-30T16:00:00.000Z');
});

test('preserves cashier metrics API errors without exposing sensitive response fields', async (t) => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => response(503, {
    status: 'error',
    message: 'Cashier metrics are unavailable.',
    password_hash: 'must-not-be-shown',
  });
  t.after(() => { globalThis.fetch = originalFetch; });

  await assert.rejects(new OrderService().getCashierMetrics(), (error) => {
    assert.equal(error.status, 503);
    assert.equal(error.message, 'Cashier metrics are unavailable.');
    assert.equal(error.message.includes('must-not-be-shown'), false);
    return true;
  });
});

test('records CASH payments with CSRF and a stable idempotency header', async (t) => {
  const originalFetch = globalThis.fetch;
  const requests = [];
  let paymentResponse;
  globalThis.fetch = async (url, options = {}) => {
    if (url.endsWith('/auth/login')) {
      return response(200, {
        status: 'success',
        staff: { role: 'CASHIER' },
        csrfToken: 'test-csrf-token',
      });
    }
    requests.push({ url, options });
    paymentResponse = response(201, paidCashResponseBody());
    return paymentResponse;
  };
  t.after(() => { globalThis.fetch = originalFetch; });

  const service = new OrderService();
  await service.login('cashier', 'test-only-password');
  const payment = await service.recordPayment('a-12', {
    method: 'CASH',
    amountReceived: '70.00',
    idempotencyKey: '8cf2bb69-70ed-4bd0-9e90-d5d331c7f5a1',
  });

  assert.equal(requests[0].url, 'http://pos.test:3000/api/orders/A-12/payments');
  assert.equal(requests[0].options.method, 'POST');
  assert.equal(requests[0].options.credentials, 'include');
  assert.equal(
    requests[0].options.headers['Idempotency-Key'],
    '8cf2bb69-70ed-4bd0-9e90-d5d331c7f5a1',
  );
  assert.equal(requests[0].options.headers['X-CSRF-Token'], 'test-csrf-token');
  assert.deepEqual(JSON.parse(requests[0].options.body), {
    payment_method: 'CASH',
    amount_received: '70.00',
  });
  assert.equal(payment.order.payment_status, 'PAID');
  assert.equal(payment.payment.change_amount, '11.00');
  assert.equal(paymentResponse.textReads, 1);
});

test('accepts a confirmed HTTP 200 idempotent payment replay', async (t) => {
  const originalFetch = globalThis.fetch;
  const replayResponse = response(200, paidCashResponseBody());
  globalThis.fetch = async () => replayResponse;
  t.after(() => { globalThis.fetch = originalFetch; });

  const service = new OrderService();
  const result = await service.recordPayment('A-12', {
    method: 'CASH',
    amountReceived: '70.00',
    idempotencyKey: '8cf2bb69-70ed-4bd0-9e90-d5d331c7f5a1',
  });

  assert.equal(result.order.payment_status, 'PAID');
  assert.equal(result.payment.payment_status, 'PAID');
  assert.equal(replayResponse.textReads, 1);
});

test('rejects mismatched or missing order payment methods as uncertain responses', async (t) => {
  const originalFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = originalFetch; });

  const cases = [
    { name: 'mismatched', paymentMethod: 'GCASH' },
    { name: 'missing', paymentMethod: undefined },
  ];
  for (const testCase of cases) {
    const body = paidCashResponseBody();
    if (testCase.paymentMethod === undefined) delete body.order.payment_method;
    else body.order.payment_method = testCase.paymentMethod;
    globalThis.fetch = async () => response(201, body);
    await assert.rejects(
      new OrderService().recordPayment('A-12', {
        method: 'CASH',
        amountReceived: '70.00',
        idempotencyKey: '8cf2bb69-70ed-4bd0-9e90-d5d331c7f5a1',
      }),
      (error) => {
        assert.equal(error.outcomeUnknown, true, testCase.name);
        assert.equal(error.responseKind, 'invalid-payment-response', testCase.name);
        return true;
      },
    );
  }
});

test('distinguishes empty, malformed JSON, and non-JSON payment responses', async (t) => {
  const originalFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = originalFetch; });

  const cases = [
    {
      name: 'empty',
      response: response(201, '  ', 'application/json; charset=utf-8'),
      kind: 'empty',
    },
    {
      name: 'malformed JSON',
      response: response(201, '{"status":', 'application/json; charset=utf-8'),
      kind: 'malformed-json',
    },
    {
      name: 'HTML',
      response: response(502, '<html>upstream failure</html>', 'text/html; charset=utf-8'),
      kind: 'non-json',
    },
  ];

  for (const testCase of cases) {
    globalThis.fetch = async () => testCase.response;
    await assert.rejects(
      new OrderService().recordPayment('A-12', {
        method: 'CASH',
        amountReceived: '70.00',
        idempotencyKey: '8cf2bb69-70ed-4bd0-9e90-d5d331c7f5a1',
      }),
      (error) => {
        assert.equal(error.outcomeUnknown, true, testCase.name);
        assert.equal(error.responseKind, testCase.kind, testCase.name);
        assert.equal(error.status, testCase.response.status, testCase.name);
        assert.equal(
          error.contentType,
          testCase.response.headers.get('content-type'),
          testCase.name,
        );
        assert.equal(error.message.includes('<html>'), false);
        return true;
      },
    );
    assert.equal(testCase.response.textReads, 1, testCase.name);
  }
});

test('reports an uncertain outcome when the payment request loses its response', async (t) => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => {
    throw new TypeError('simulated connection loss');
  };
  t.after(() => { globalThis.fetch = originalFetch; });

  await assert.rejects(
    new OrderService().recordPayment('A-12', {
      method: 'CASH',
      amountReceived: '70.00',
      idempotencyKey: '8cf2bb69-70ed-4bd0-9e90-d5d331c7f5a1',
    }),
    (error) => {
      assert.equal(error.outcomeUnknown, true);
      assert.equal(error.responseKind, 'network');
      assert.match(error.message, /Payment outcome is unknown/);
      return true;
    },
  );
});

test('Go Back, backdrop, and Escape cannot dismiss a pending payment request', async () => {
  const state = createPaymentAttemptState();
  assert.equal(state.begin({
    orderNumber: 'A-12',
    method: 'CASH',
    amountReceived: '70.00',
    idempotencyKey: '8cf2bb69-70ed-4bd0-9e90-d5d331c7f5a1',
  }), true);
  const savedAttempt = state.currentAttempt;
  let releaseRequest;
  const pendingRequest = state.submit(
    () => new Promise((resolve) => { releaseRequest = resolve; }),
  );
  const cancelButton = eventTarget();
  const backdrop = eventTarget();
  const documentObject = eventTarget();
  let dismissCount = 0;
  let modalHidden = false;
  const closePaymentConfirmation = () => {
    if (state.dismiss()) {
      dismissCount += 1;
      modalHidden = true;
    }
  };
  bindPaymentConfirmationDismissHandlers({
    cancelButton,
    backdrop,
    documentObject,
  }, closePaymentConfirmation);

  cancelButton.dispatch('click');
  backdrop.dispatch('click');
  documentObject.dispatch('keydown', { key: 'Escape' });
  assert.equal(dismissCount, 0);
  assert.equal(state.requestInFlight, true);
  assert.strictEqual(state.currentAttempt, savedAttempt);
  assert.equal(modalHidden, false);

  releaseRequest('response lost');
  await pendingRequest;
  assert.strictEqual(state.currentAttempt, savedAttempt);
  assert.equal(dismissCount, 0);
});

test('Go Back hides an uncertain attempt without clearing it', async () => {
  const state = createPaymentAttemptState();
  state.begin({
    orderNumber: 'A-12',
    method: 'CASH',
    amountReceived: '70.00',
    idempotencyKey: '8cf2bb69-70ed-4bd0-9e90-d5d331c7f5a1',
  });
  const savedAttempt = state.currentAttempt;
  await assert.rejects(
    state.submit(async () => { throw new Error('response lost'); }),
  );
  state.markOutcomeUnknown();
  let modalHidden = false;
  const cancelButton = eventTarget();
  bindPaymentConfirmationDismissHandlers({
    cancelButton,
    backdrop: eventTarget(),
    documentObject: eventTarget(),
  }, () => {
    if (state.dismiss()) modalHidden = true;
  });

  cancelButton.dispatch('click');

  assert.equal(modalHidden, true);
  assert.strictEqual(state.currentAttempt, savedAttempt);
  assert.equal(state.outcomeUnknown, true);
});

test('reopening after Go Back retries the same idempotency key and exact payload', async (t) => {
  const originalFetch = globalThis.fetch;
  const requests = [];
  let calls = 0;
  globalThis.fetch = async (url, options = {}) => {
    requests.push({ url, options: { ...options, headers: { ...options.headers } } });
    calls += 1;
    if (calls === 1) throw new TypeError('simulated response loss');
    return response(200, paidCashResponseBody());
  };
  t.after(() => { globalThis.fetch = originalFetch; });

  const service = new OrderService();
  const state = createPaymentAttemptState();
  state.begin({
    orderNumber: 'A-12',
    method: 'CASH',
    amountReceived: '70.00',
    idempotencyKey: '8cf2bb69-70ed-4bd0-9e90-d5d331c7f5a1',
  });
  const savedAttempt = state.currentAttempt;
  await assert.rejects(
    state.submit((attempt) => service.recordPayment(attempt.orderNumber, attempt)),
    (error) => {
      state.markOutcomeUnknown();
      return error.outcomeUnknown === true;
    },
  );
  assert.strictEqual(state.currentAttempt, savedAttempt);
  assert.equal(state.outcomeUnknown, true);
  assert.equal(state.dismiss(), true);
  assert.strictEqual(getPaymentAttemptForOrder(state, 'A-12'), savedAttempt);
  assert.equal(state.begin({
    orderNumber: 'A-12',
    method: 'CASH',
    amountReceived: '70.00',
    idempotencyKey: 'new-key',
  }), false);
  assert.strictEqual(state.currentAttempt, savedAttempt);
  const replay = await state.submit(
    (attempt) => service.recordPayment(attempt.orderNumber, attempt),
  );

  assert.equal(replay.payment.payment_status, 'PAID');
  assert.equal(requests.length, 2);
  assert.equal(requests[0].url, requests[1].url);
  assert.equal(
    requests[0].options.headers['Idempotency-Key'],
    requests[1].options.headers['Idempotency-Key'],
  );
  assert.equal(requests[0].options.body, requests[1].options.body);
  assert.equal(
    requests[0].options.headers['Idempotency-Key'],
    savedAttempt.idempotencyKey,
  );
  assert.deepEqual(JSON.parse(requests[0].options.body), {
    payment_method: 'CASH',
    amount_received: '70.00',
  });
  assert.equal(state.resolve(), true);
  assert.equal(state.currentAttempt, null);
  assert.equal(state.dismiss(), true);
});

test('requires a verified GCash reference before sending a payment request', async () => {
  const service = new OrderService();
  await assert.rejects(
    service.recordPayment('A-12', {
      method: 'GCASH',
      referenceNumber: 'Ref-123',
      gcashManuallyVerified: false,
      idempotencyKey: '8cf2bb69-70ed-4bd0-9e90-d5d331c7f5a1',
    }),
    /Verify GCash receipt/,
  );
});

test('cashier order retries keep the same idempotency key and payload after a non-JSON response', async (t) => {
  const originalFetch = globalThis.fetch;
  const requests = [];
  globalThis.fetch = async (url, options = {}) => {
    if (url.endsWith('/auth/login')) {
      return response(200, {
        status: 'success',
        staff: staff(),
        csrfToken: 'test-csrf-token',
      });
    }
    requests.push({ url, options: { ...options, headers: { ...options.headers } } });
    return response(404, '<!DOCTYPE html><html></html>', 'text/html; charset=utf-8');
  };
  t.after(() => { globalThis.fetch = originalFetch; });

  const service = new OrderService();
  await service.login('cashier.one', 'test-only-password');
  const payload = {
    order_type: 'DINE_IN',
    payment_method: 'CASH',
    items: [{ product_id: 7, quantity: 2 }],
  };
  const idempotencyKey = '8cf2bb69-70ed-4bd0-9e90-d5d331c7f5a1';
  const requestOrder = () => service.createCashierOrder(payload, idempotencyKey);
  const verifyUncertainResponse = (error) =>
    error.status === 404
    && error.responseKind === 'non-json'
    && error.outcomeUnknown === true;

  await assert.rejects(requestOrder(), verifyUncertainResponse);
  await assert.rejects(requestOrder(), verifyUncertainResponse);

  assert.equal(requests.length, 2);
  assert.equal(requests[0].url, 'http://pos.test:3000/api/cashier/orders');
  for (const request of requests) {
    assert.equal(request.options.method, 'POST');
    assert.equal(request.options.headers['Idempotency-Key'], idempotencyKey);
    assert.equal(request.options.headers['X-CSRF-Token'], 'test-csrf-token');
    assert.deepEqual(JSON.parse(request.options.body), payload);
  }
  assert.deepEqual(requests[0].options, requests[1].options);
});
