import {
  canChangeStaffAccess,
  canManageStaff,
  clearStaffPasswordValidity,
  orderService,
  validateStaffPasswordInput,
} from './order-service.js';
import { calculateVatInclusiveBreakdown } from './vat.js';

const PRODUCT_IMAGE_API_ORIGIN = new URL(
  `${(window.DMF_API_BASE_URL || 'http://127.0.0.1:3000').replace(/\/+$/, '')}/`,
).origin;
const CASHIER_API_BASE_URL = (window.DMF_API_BASE_URL || 'http://127.0.0.1:3000').replace(/\/+$/, '');
const AUTH_THEME_PREFERENCE_KEY = 'dmf-cashier-auth-theme';
const PAYMENT_REFRESH_ERROR_MESSAGE = 'Payment was recorded, but the order list could not be refreshed.';
const CASHIER_PRODUCT_IMAGES = {
  'Cheese Pizza|Slice': '../assets/product-images/transparent/cheese-pizza.png',
  'Cheese Pizza|Whole': '../assets/product-images/transparent/cheese-pizza.png',
  'Pepperoni Pizza|Slice': '../assets/product-images/transparent/pepperoni-pizza.png',
  'Pepperoni Pizza|Whole': '../assets/product-images/transparent/pepperoni-pizza.png',
  'Hawaiian Pizza|Slice': '../assets/product-images/transparent/hawaiian-pizza.png',
  'Hawaiian Pizza|Whole': '../assets/product-images/transparent/hawaiian-pizza.png',
  'All-Meat Pizza|Slice': '../assets/product-images/transparent/all-meat-pizza.png',
  'All-Meat Pizza|Whole': '../assets/product-images/transparent/all-meat-pizza.png',
  'Regular Fries|default': '../assets/product-images/transparent/regular-fries.png',
  'Cheese Fries|default': '../assets/product-images/transparent/cheese-fries.png',
  'Bacon Cheese Fries|default': '../assets/product-images/transparent/bacon-cheese-fries.png',
  'Classic Cheeseburger|default': '../assets/product-images/transparent/classic-cheeseburger.png',
  'Double Cheeseburger|default': '../assets/product-images/transparent/double-cheeseburger.png',
  'Crispy Chicken Burger|default': '../assets/product-images/transparent/crispy-chicken-burger.png',
  'Soft Drink|default': '../assets/product-images/transparent/soft-drinks.png',
  'Iced Tea|default': '../assets/product-images/transparent/ice-tea.png',
  'Lemonade|default': '../assets/product-images/transparent/lemonade.png',
  'Water|default': '../assets/product-images/transparent/water-gulaman.png',
  'Barkada Combo|default': '../assets/product-images/transparent/barkada-combo.png',
  'Burger Combo|default': '../assets/product-images/transparent/burger-combo.png',
};

export function resolveAuthTheme(preference) {
  return preference === 'light' ? 'light' : 'dark';
}

export function formatAuthClock(date = new Date()) {
  const parts = new Intl.DateTimeFormat('en-US', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
    timeZone: 'Asia/Manila',
  }).formatToParts(date);
  const part = (type) => parts.find((item) => item.type === type)?.value || '';
  return `${part('weekday').toUpperCase()}, ${part('month').toUpperCase()} ${part('day')} · ${part('hour')}:${part('minute')}:${part('second')}`;
}

export function isVerifiedBackendHealth(response, payload) {
  return response?.ok === true && payload?.status === 'success';
}

export function createPaymentAttemptState() {
  let currentAttempt = null;
  let requestInFlight = false;
  let outcomeUnknown = false;
  let hasBeenSubmitted = false;

  return {
    get currentAttempt() { return currentAttempt; },
    get requestInFlight() { return requestInFlight; },
    get outcomeUnknown() { return outcomeUnknown; },
    begin(attempt) {
      if (currentAttempt || requestInFlight) return false;
      currentAttempt = Object.freeze({ ...attempt });
      outcomeUnknown = false;
      hasBeenSubmitted = false;
      return true;
    },
    async submit(recordPayment) {
      if (!currentAttempt || requestInFlight) return null;
      requestInFlight = true;
      hasBeenSubmitted = true;
      outcomeUnknown = false;
      try {
        return await recordPayment(currentAttempt);
      } finally {
        requestInFlight = false;
      }
    },
    markOutcomeUnknown() {
      if (currentAttempt) outcomeUnknown = true;
    },
    dismiss() {
      if (requestInFlight) return false;
      if (!hasBeenSubmitted) this.resolve();
      return true;
    },
    resolve() {
      if (requestInFlight) return false;
      currentAttempt = null;
      outcomeUnknown = false;
      hasBeenSubmitted = false;
      return true;
    },
  };
}

export function getPaymentAttemptForOrder(state, orderNumber) {
  const attempt = state.currentAttempt;
  return attempt?.orderNumber === orderNumber ? attempt : null;
}

export function bindPaymentConfirmationDismissHandlers(
  { cancelButton, backdrop, documentObject },
  closePaymentConfirmation,
) {
  cancelButton.addEventListener('click', closePaymentConfirmation);
  backdrop.addEventListener('click', (event) => {
    if (event.target === event.currentTarget) closePaymentConfirmation();
  });
  documentObject.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !backdrop.hidden) closePaymentConfirmation();
  });
}

const $ = (selector) => document.querySelector(selector);
const currency = (amount) => `₱${Number(amount).toFixed(2)}`;
const DATE_TIME_OPTIONS = {
  weekday: 'short',
  month: 'short',
  day: 'numeric',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  timeZone: 'Asia/Manila',
};
const dateTime = (iso) => new Date(iso).toLocaleString('en-PH', DATE_TIME_OPTIONS);
const POS_VIEWS = new Set([
  'new-order',
  'order-lookup',
  'payment-status',
  'order-history',
  'administration',
]);

export function shouldTriggerCreateOrderShortcut({
  key,
  repeat,
  newOrderActive,
  createButtonDisabled,
  target,
  activeElement,
}) {
  const isEditableTarget = (element) => {
    if (!element) return false;
    const tagName = element.tagName?.toLowerCase();
    const inputType = element.type?.toLowerCase();
    return element.isContentEditable
      || element.getAttribute?.('role') === 'textbox'
      || tagName === 'textarea'
      || tagName === 'select'
      || (tagName === 'input'
        && !['radio', 'checkbox', 'button', 'submit', 'reset', 'hidden'].includes(inputType));
  };
  return key === 'F2'
    && !repeat
    && newOrderActive
    && !createButtonDisabled
    && !isEditableTarget(target)
    && !isEditableTarget(activeElement);
}

export function canAccessCashierView(view, staff) {
  return POS_VIEWS.has(view)
    && (view !== 'administration' || canManageStaff(staff));
}

export function getStaffInitials(displayName) {
  const parts = String(displayName ?? '').trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '';
  const first = Array.from(parts[0]);
  const last = Array.from(parts[parts.length - 1]);
  return (parts.length > 1
    ? `${first[0]}${last[0]}`
    : first.slice(0, 2).join('')
  ).toLocaleUpperCase();
}

export function getVerifiedPaymentRecord(order) {
  if (order?.payment_status !== 'PAID' || !Array.isArray(order.payment_history)) return null;
  return order.payment_history.find((payment) => (
    payment.payment_status === 'PAID'
    && ['CASH', 'GCASH'].includes(payment.payment_method)
    && Number.isFinite(Number(payment.amount))
    && Number(payment.amount) > 0
  )) ?? null;
}

export function findOrdersByIdentifier(orders, value) {
  const identifier = String(value ?? '').trim().replace(/^#/, '').toLocaleUpperCase();
  if (!identifier) return [];

  const internalMatches = orders.filter(
    (order) => String(order.order_number ?? '').toLocaleUpperCase() === identifier,
  );
  if (internalMatches.length > 0) return internalMatches;

  return orders.filter(
    (order) => String(order.display_order_number ?? '').toLocaleUpperCase() === identifier,
  );
}

export function filterOrderHistory(orders, {
  query = '',
  paymentStatus = 'ALL',
  orderType = 'ALL',
} = {}) {
  const normalizedQuery = String(query).trim().replace(/^#/, '').toLocaleUpperCase();
  return orders.filter((order) => {
    const searchableValues = [
      order.order_number,
      order.display_order_number,
      order.display_order_date,
      dateTime(order.created_at),
    ];
    const matchesQuery = !normalizedQuery || searchableValues.some(
      (value) => String(value ?? '').toLocaleUpperCase().includes(normalizedQuery),
    );
    const matchesPaymentStatus = paymentStatus === 'ALL'
      || order.payment_status === paymentStatus;
    const matchesOrderType = orderType === 'ALL' || order.order_type === orderType;
    return matchesQuery && matchesPaymentStatus && matchesOrderType;
  });
}

export function filterPendingOrders(orders, orderType = 'ALL') {
  return orders
    .filter((order) => order.payment_status === 'PENDING'
      && (orderType === 'ALL' || order.order_type === orderType))
    .sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
}

export function filterReadyCollectionOrders(orders) {
  return orders
    .filter((order) => order.order_status === 'READY' && order.payment_status === 'PAID')
    .sort((a, b) => new Date(a.created_at) - new Date(b.created_at));
}

export function formatCollectionOrderLabel(order) {
  return order.display_order_number == null
    ? `Legacy · ${order.order_number}`
    : `#${order.display_order_number}`;
}

export function createCollectionActionController({
  markOrderCollected,
  refreshOrders,
  onCollected,
  onMessage,
  onRequestStateChange = () => {},
}) {
  let requestInProgress = false;

  return {
    get requestInProgress() { return requestInProgress; },
    async confirm(order, confirmed) {
      if (confirmed !== true || requestInProgress) return false;

      requestInProgress = true;
      onRequestStateChange(true);
      try {
        try {
          await markOrderCollected(order.order_number);
        } catch (error) {
          if (error.status === 409) {
            onMessage(
              'This order is no longer eligible for collection. The order list will be refreshed.',
              'error',
            );
            await refreshOrders();
          } else {
            const label = formatCollectionOrderLabel(order);
            onMessage(
              `Unable to mark ${
                order.display_order_number == null ? label : `order ${label}`
              } as collected: ${error.message}`,
              'error',
            );
          }
          return false;
        }

        onCollected(order);
        const label = formatCollectionOrderLabel(order);
        onMessage(
          `${order.display_order_number == null ? label : `Order ${label}`} marked as collected.`,
          'success',
        );
        await refreshOrders();
        return true;
      } finally {
        requestInProgress = false;
        onRequestStateChange(false);
      }
    },
  };
}

export function formatSettledTodayAmount(amount) {
  const match = /^(\d+)\.(\d{2})$/.exec(amount);
  if (!match) throw new Error('The settled payment total is invalid.');
  return `₱${match[1].replace(/\B(?=(\d{3})+(?!\d))/g, ',')}.${match[2]}`;
}

export function formatSettledTodayBusinessDate(businessDate) {
  if (typeof businessDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(businessDate)) {
    throw new Error('The cashier metrics API returned an invalid business date.');
  }
  const date = new Date(`${businessDate}T00:00:00Z`);
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== businessDate) {
    throw new Error('The cashier metrics API returned an invalid business date.');
  }
  const formattedDate = new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(date);
  return `${formattedDate} · Asia/Manila`;
}

export function settledTodayRefreshDelay(nextRefreshAt, now = Date.now()) {
  const refreshAt = Date.parse(nextRefreshAt);
  if (!Number.isFinite(refreshAt)) {
    throw new Error('The cashier metrics API returned an invalid refresh time.');
  }
  return Math.max(0, refreshAt - now);
}

export function createSettledTodayKpiController({
  getMetrics,
  render,
  onError = () => {},
  setTimeoutFn,
  clearTimeoutFn,
  now = Date.now,
}) {
  let scheduledRefresh = null;
  let requestId = 0;

  function clearScheduledRefresh() {
    if (scheduledRefresh !== null) clearTimeoutFn(scheduledRefresh);
    scheduledRefresh = null;
  }

  async function refresh() {
    const activeRequestId = ++requestId;
    clearScheduledRefresh();
    try {
      const metrics = await getMetrics();
      if (activeRequestId !== requestId) return false;
      render({
        amount: formatSettledTodayAmount(metrics.settled_today),
        businessDate: formatSettledTodayBusinessDate(metrics.business_date),
      });
      scheduledRefresh = setTimeoutFn(() => {
        scheduledRefresh = null;
        void refresh();
      }, settledTodayRefreshDelay(metrics.next_refresh_at, now()));
      return true;
    } catch (error) {
      if (activeRequestId !== requestId) return false;
      render({
        amount: 'Unavailable',
        businessDate: 'Settled payment total is unavailable.',
      });
      onError(error);
      if (activeRequestId !== requestId) return false;
      scheduledRefresh = setTimeoutFn(() => {
        scheduledRefresh = null;
        void refresh();
      }, 60_000);
      return false;
    }
  }

  return {
    refresh,
    stop() {
      requestId += 1;
      clearScheduledRefresh();
    },
  };
}

let selectedOrderNumber = null;
let selectedOrder = null;
let orderLookupRequestId = 0;
let orderSearchResolutionRequestId = 0;
let orderLookupInProgress = false;
const paymentAttempt = createPaymentAttemptState();
let lookupMessageTimer = null;
let currentStaff = null;
let loginInProgress = false;
let authConnectivityRefreshInterval = null;
let authConnectivityCheckInProgress = false;
let currentView = 'order-lookup';
let currentOrders = [];
let pendingCollectionOrderNumber = null;
let historySyncToastTimer = null;
let paymentRecordRequestId = 0;
let paymentRecordTrigger = null;
let lastOrderRefreshContext = {
  refreshErrorMessage: PAYMENT_REFRESH_ERROR_MESSAGE,
  showReceiptRefreshNotice: true,
  refreshMetrics: true,
};
let productCatalog = [];
let productCatalogLoaded = false;
let productCatalogLoading = false;
let activeProductCategory = 'All';
let cartItems = [];
let orderCreationAttempt = null;
let orderCreationInProgress = false;
const receiptTransactions = new Set();
let historyPaymentStatusFilter = 'ALL';
let pendingQueueTypeFilter = 'ALL';
const settledTodayKpi = createSettledTodayKpiController({
  getMetrics: () => orderService.getCashierMetrics(),
  render: ({ amount, businessDate }) => {
    setText('#settledTodayAmount', amount);
    setText('#settledTodayDate', businessDate);
  },
  onError: (error) => {
    if (error.status === 401) handleStaffAuthorizationError(error);
  },
  setTimeoutFn: (callback, delay) => window.setTimeout(callback, delay),
  clearTimeoutFn: (timer) => window.clearTimeout(timer),
});
const collectionAction = createCollectionActionController({
  markOrderCollected: async (orderNumber) => {
    try {
      return await orderService.markOrderCollected(orderNumber);
    } catch (error) {
      handleStaffAuthorizationError(error);
      throw error;
    }
  },
  refreshOrders: () => updateDashboard({
    preserveOnError: true,
    refreshErrorMessage: 'The order list could not be refreshed after the collection request.',
    showReceiptRefreshNotice: false,
    refreshMetrics: false,
  }),
  onCollected: (order) => {
    currentOrders = currentOrders.map((currentOrder) =>
      currentOrder.order_number === order.order_number
        ? { ...currentOrder, order_status: 'COLLECTED' }
        : currentOrder);
    renderDashboardOrders(currentOrders);
  },
  onMessage: showReadyCollectionMessage,
  onRequestStateChange: (inProgress) => {
    $('#confirmCollectionButton').disabled = inProgress;
    $('#cancelCollectionButton').disabled = inProgress;
    $('#refreshReadyCollectionButton').disabled = inProgress;
    $('#readyCollectionList').querySelectorAll('[data-collect-order]').forEach((button) => {
      button.disabled = inProgress;
    });
  },
});

function showLookupMessage(message, type = 'error') {
  const el = $('#lookupMessage');
  el.textContent = message;
  el.className = `inline-message ${type}`;
  if (lookupMessageTimer) window.clearTimeout(lookupMessageTimer);
  if (message) {
    lookupMessageTimer = window.setTimeout(() => {
      el.textContent = '';
      el.className = 'inline-message';
    }, 5000);
  }
}

function showReadyCollectionMessage(message, type = 'error') {
  const element = $('#readyCollectionMessage');
  element.textContent = message;
  element.className = `inline-message ${type}`;
}

function setText(selector, value) {
  $(selector).textContent = value;
}

function showStaffMessage(message, type = 'error') {
  const element = $('#staffManagementMessage');
  element.textContent = message;
  element.className = `inline-message ${type}`;
}

function closeMobileNavigation() {
  $('#posSidebar').classList.remove('is-open');
  $('#mobileNavigationToggle').setAttribute('aria-expanded', 'false');
  $('#sidebarScrim').hidden = true;
}

function setActiveView(view, { focusId = null, focus = true } = {}) {
  if (!canAccessCashierView(view, currentStaff)) return false;

  currentView = view;
  document.querySelectorAll('[data-view-panel]').forEach((panel) => {
    panel.hidden = panel.dataset.viewPanel !== view;
  });
  document.querySelectorAll('[data-view-target]').forEach((button) => {
    const active = button.dataset.viewTarget === view;
    button.classList.toggle('is-active', active);
    if (active) button.setAttribute('aria-current', 'page');
    else button.removeAttribute('aria-current');
  });
  closeMobileNavigation();
  if (focus) {
    const target = focusId ? document.getElementById(focusId) : null;
    const headingId = {
      'new-order': 'newOrderTitle',
      administration: 'staffManagementTitle',
      'order-lookup': 'orderLookupTitle',
      'payment-status': 'paymentStatusTitle',
      'order-history': 'orderHistoryTitle',
    }[view];
    document.getElementById(target ? focusId : headingId)?.focus();
  }
  return true;
}

function updateNavigationAccess() {
  const canAdministerStaff = canManageStaff(currentStaff);
  $('#administrationNavigation').hidden = !canAdministerStaff;
  $('#posSidebar').setAttribute(
    'aria-label',
    canAdministerStaff ? 'Admin navigation' : 'Cashier navigation',
  );
  if (currentView === 'administration' && !canAdministerStaff) {
    setActiveView('order-lookup', { focus: false });
  }
}

function renderCurrentStaff(staff) {
  const isAdmin = canManageStaff(staff);
  $('#adminHeaderIdentity').hidden = !isAdmin;
  $('#cashierHeaderIdentity').hidden = isAdmin;
  setText('#currentStaffName', staff.display_name);
  setText('#currentStaffRole', staff.role);
  setText('#cashierInitials', getStaffInitials(staff.display_name));
}

function handleStaffAuthorizationError(error) {
  if (error.status !== 401) return false;
  currentStaff = null;
  settledTodayKpi.stop();
  orderCreationAttempt = null;
  orderCreationInProgress = false;
  closeNewOrderPanel({ force: true });
  renderCart();
  updateNavigationAccess();
  setActiveView('order-lookup', { focus: false });
  $('#dashboardView').hidden = true;
  $('#authView').hidden = false;
  $('#welcomeScreen').hidden = true;
  $('#loginScreen').hidden = false;
  startAuthConnectivityChecks();
  $('#loginError').textContent = 'Your staff session expired. Please sign in again.';
  $('#loginError').hidden = false;
  return true;
}

function renderStaff(staff) {
  const tbody = $('#staffRows');
  tbody.replaceChildren();

  staff.forEach((member) => {
    const canChangeAccess = canChangeStaffAccess(currentStaff, member);
    const isCurrentAdmin = canManageStaff(currentStaff) && member.id === currentStaff.id;
    const row = document.createElement('tr');
    if (!member.is_active) row.classList.add('inactive-staff-row');
    row.append(makeElement('td', '', member.username));

    const nameCell = makeElement('td');
    const nameInput = document.createElement('input');
    nameInput.type = 'text';
    nameInput.value = member.display_name;
    nameInput.maxLength = 100;
    nameInput.setAttribute('aria-label', `Display name for ${member.username}`);
    nameCell.append(nameInput);
    row.append(nameCell);

    const roleCell = makeElement('td');
    const roleSelect = document.createElement('select');
    roleSelect.setAttribute('aria-label', `Role for ${member.username}`);
    const roleOptions = member.role === 'ADMIN'
      ? [['ADMIN', 'Admin (existing)'], ['CASHIER', 'Cashier'], ['KITCHEN', 'Kitchen Staff']]
      : [['CASHIER', 'Cashier'], ['KITCHEN', 'Kitchen Staff']];
    roleOptions.forEach(([value, label]) => {
      const option = document.createElement('option');
      option.value = value;
      option.textContent = label;
      option.selected = member.role === value;
      option.disabled = value === 'ADMIN';
      roleSelect.append(option);
    });
    roleSelect.disabled = !canChangeAccess;
    roleCell.append(roleSelect);
    row.append(roleCell);

    const statusCell = makeElement('td');
    statusCell.append(makeElement(
      'span',
      `staff-status ${member.is_active ? 'active' : 'inactive'}`,
      member.is_active ? 'Active' : 'Inactive',
    ));
    row.append(statusCell);

    const actionCell = makeElement('td', 'staff-actions');
    const saveButton = makeElement('button', 'text-action', 'Save changes');
    saveButton.type = 'button';
    saveButton.addEventListener('click', () => {
      const updates = {};
      if (nameInput.value.trim() !== member.display_name) {
        updates.display_name = nameInput.value.trim();
      }
      if (canChangeAccess && roleSelect.value !== member.role) {
        updates.role = roleSelect.value;
      }
      if (Object.keys(updates).length === 0) {
        showStaffMessage('No changes to save.', 'success');
        return;
      }
      void updateStaffMember(member, updates, saveButton);
    });
    actionCell.append(saveButton);

    const statusButton = makeElement(
      'button',
      'text-action',
      member.is_active ? 'Deactivate' : 'Activate',
    );
    statusButton.type = 'button';
    statusButton.disabled = !canChangeAccess;
    statusButton.setAttribute(
      'aria-label',
      `${member.is_active ? 'Deactivate' : 'Activate'} ${member.username}`,
    );
    statusButton.addEventListener('click', () => {
      if (member.is_active && !window.confirm(`Deactivate ${member.username}? They will lose access immediately.`)) {
        return;
      }
      void updateStaffMember(member, { is_active: !member.is_active }, statusButton);
    });
    actionCell.append(statusButton);
    if (isCurrentAdmin) {
      actionCell.append(makeElement('small', 'staff-self-note', 'Your account is protected.'));
    }
    row.append(actionCell);
    tbody.append(row);
  });
}

async function loadStaffList() {
  if (!canManageStaff(currentStaff)) return;
  const loading = $('#staffListLoading');
  const errorState = $('#staffListError');
  const empty = $('#staffListEmpty');
  loading.hidden = false;
  errorState.hidden = true;
  empty.hidden = true;
  $('#staffRows').replaceChildren();
  try {
    const staff = await orderService.getStaff();
    if (!canManageStaff(currentStaff)) return;
    renderStaff(staff);
    empty.hidden = staff.length !== 0;
  } catch (error) {
    if (handleStaffAuthorizationError(error)) return;
    errorState.textContent = `Unable to load staff accounts: ${error.message}`;
    errorState.hidden = false;
  } finally {
    loading.hidden = true;
  }
}

async function updateStaffMember(member, updates, button) {
  if (!canManageStaff(currentStaff)) return;
  button.disabled = true;
  try {
    await orderService.updateStaff(member.id, updates);
    showStaffMessage('Staff account updated.', 'success');
    await loadStaffList();
  } catch (error) {
    if (!handleStaffAuthorizationError(error)) {
      showStaffMessage(`Unable to update staff account: ${error.message}`);
    }
  } finally {
    button.disabled = false;
  }
}

async function createStaff(event) {
  event.preventDefault();
  if (!canManageStaff(currentStaff)) return;
  const form = $('#staffCreateForm');
  const passwordInput = $('#newStaffPassword');
  const password = passwordInput.value;
  if (!validateStaffPasswordInput(passwordInput)) {
    passwordInput.reportValidity();
    return;
  }
  const button = $('#createStaffButton');
  button.disabled = true;
  try {
    await orderService.createStaff({
      username: $('#newStaffUsername').value.trim().toLowerCase(),
      display_name: $('#newStaffDisplayName').value.trim(),
      role: $('#newStaffRole').value,
      password,
    });
    form.reset();
    showStaffMessage('Staff account created.', 'success');
    await loadStaffList();
  } catch (error) {
    if (!handleStaffAuthorizationError(error)) {
      showStaffMessage(`Unable to create staff account: ${error.message}`);
    }
  } finally {
    button.disabled = false;
  }
}

function updateHeaderClock() {
  const now = new Date();
  const clock = $('#todayLabel');
  clock.dateTime = now.toISOString();
  clock.textContent = now.toLocaleString('en-PH', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'Asia/Manila',
  });
}

function makeElement(tag, className, text) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text !== undefined) element.textContent = text;
  return element;
}

function isBarkadaComboProduct(product) {
  return product.category === 'Combos' && /^Barkada Combo(?:\s|$)/i.test(product.name);
}

function getPizzaProductDisplay(product) {
  if (product.category === 'Pizza') {
    const match = product.name.match(/^(.*?)\s+\((Slice|Whole)\)$/i);
    if (match) return { name: match[1], variation: match[2] };
  }
  return { name: product.name, variation: '' };
}

export function resolveProductImageSources(product) {
  const display = getPizzaProductDisplay(product);
  const imageName = isBarkadaComboProduct(product) ? 'Barkada Combo' : display.name;
  const variation = display.variation || product.variation || 'default';
  const sources = [];

  if (typeof product.image_url === 'string' && product.image_url.trim()) {
    sources.push(new URL(product.image_url, `${PRODUCT_IMAGE_API_ORIGIN}/`).href);
  }

  const mappedImage = CASHIER_PRODUCT_IMAGES[`${imageName}|${variation}`];
  if (mappedImage) sources.push(new URL(mappedImage, import.meta.url).href);

  return [...new Set(sources)];
}

function makeProductImage(product) {
  const sources = resolveProductImageSources(product);
  if (sources.length === 0) {
    return makeElement('div', 'product-image-fallback', 'Image unavailable');
  }

  const image = document.createElement('img');
  image.className = 'product-image';
  image.alt = product.name;
  image.loading = 'lazy';
  image.decoding = 'async';
  let sourceIndex = 0;
  image.addEventListener('error', () => {
    sourceIndex += 1;
    if (sourceIndex < sources.length) {
      image.src = sources[sourceIndex];
    } else {
      image.replaceWith(makeElement('div', 'product-image-fallback', 'Image unavailable'));
    }
  });
  image.src = sources[0];
  return image;
}

function showNewOrderMessage(message, type = 'error') {
  const element = $('#newOrderMessage');
  element.textContent = message;
  element.className = message ? `inline-message ${type}` : 'inline-message';
}

function canCreateCashierOrder() {
  return currentStaff?.role === 'ADMIN' || currentStaff?.role === 'CASHIER';
}

function syncOrderCreationControls() {
  const locked = orderCreationInProgress || Boolean(orderCreationAttempt?.outcomeUnknown);
  const retrying = Boolean(orderCreationAttempt?.outcomeUnknown);
  document.querySelectorAll('input[name="newOrderType"]').forEach((input) => {
    input.disabled = locked;
  });
  document.querySelectorAll('input[name="newOrderPaymentMethod"]').forEach((input) => {
    input.disabled = locked;
  });
  $('#productCategories').querySelectorAll('button').forEach((button) => {
    button.disabled = locked;
  });
  $('#productMenu').querySelectorAll('button, select').forEach((control) => {
    control.disabled = locked || control.dataset.unavailable === 'true';
  });
  $('#cartItems').querySelectorAll('button').forEach((button) => {
    button.disabled = locked || button.dataset.disabled === 'true';
  });
  $('#clearCartButton').disabled = locked || cartItems.length === 0;
  const orderType = document.querySelector('input[name="newOrderType"]:checked');
  const paymentMethod = document.querySelector('input[name="newOrderPaymentMethod"]:checked');
  const canCreate = cartItems.length > 0
    && Boolean(orderType?.value)
    && Boolean(paymentMethod);
  const createButton = $('#createCashierOrderButton');
  createButton.querySelector('.create-order-label').textContent = orderCreationInProgress
    ? 'Creating order…'
    : (retrying ? 'Retry order request' : 'Create order');
  createButton.disabled = orderCreationInProgress || (!retrying && !canCreate);
  $('#newOrderButton').disabled = locked;
  $('#newOrderButton').hidden = !canCreateCashierOrder();
}

function renderProductCategories() {
  const container = $('#productCategories');
  container.replaceChildren();
  const categories = ['All', ...new Set(productCatalog.map((product) => product.category))];
  categories.forEach((category) => {
    const button = makeElement(
      'button',
      `button button-quiet category-filter${category === activeProductCategory ? ' is-active' : ''}`,
      category,
    );
    button.type = 'button';
    button.setAttribute('aria-pressed', String(category === activeProductCategory));
    button.addEventListener('click', () => {
      activeProductCategory = category;
      renderProductCategories();
      renderProductMenu();
    });
    container.append(button);
  });
  syncOrderCreationControls();
}

function renderProductMenu() {
  const container = $('#productMenu');
  container.replaceChildren();
  const products = productCatalog.filter(
    (product) => activeProductCategory === 'All' || product.category === activeProductCategory,
  );
  if (products.length === 0) {
    container.append(makeElement('p', 'catalog-empty', 'No products in this category.'));
    syncOrderCreationControls();
    return;
  }

  const wholePizzas = productCatalog.filter((product) =>
    product.category === 'Pizza'
    && product.is_available
    && /\(Whole\)$/i.test(product.name));

  products.forEach((product) => {
    const card = makeElement('article', 'product-card');
    const display = getPizzaProductDisplay(product);
    const heading = makeElement('h4', 'product-card-title', display.name);
    if (display.variation) {
      heading.append(makeElement('small', 'product-variation', display.variation));
    }
    card.append(makeProductImage(product), heading);
    card.append(makeElement('p', 'product-category-label', product.category));
    card.append(makeElement(
      'strong',
      'product-price',
      formatCents(centsFromValue(product.price)),
    ));

    if (!product.is_available) {
      card.append(makeElement('span', 'unavailable-label', 'Unavailable'));
    }

    const isCombo = isBarkadaComboProduct(product);
    const selections = [];
    if (isCombo) {
      const selectionGroup = makeElement('div', 'combo-selections');
      for (let index = 0; index < 2; index += 1) {
        const label = makeElement('label', 'combo-selection', `Whole pizza ${index + 1}`);
        const select = document.createElement('select');
        select.className = 'combo-pizza-select';
        select.setAttribute('aria-label', `Whole pizza ${index + 1} for ${product.name}`);
        const placeholder = document.createElement('option');
        placeholder.value = '';
        placeholder.textContent = 'Choose a whole pizza';
        select.append(placeholder);
        wholePizzas.forEach((pizza) => {
          const option = document.createElement('option');
          option.value = String(pizza.id);
          option.textContent = getPizzaProductDisplay(pizza).name;
          select.append(option);
        });
        const unavailable = !product.is_available || wholePizzas.length === 0;
        select.dataset.unavailable = String(unavailable);
        select.disabled = unavailable;
        label.append(select);
        selectionGroup.append(label);
        selections.push(select);
      }
      card.append(selectionGroup);
    }

    const addButton = makeElement('button', 'button button-primary product-add-button');
    addButton.type = 'button';
    const disabled = !product.is_available || (isCombo && wholePizzas.length === 0);
    addButton.dataset.unavailable = String(disabled);
    addButton.disabled = disabled;
    if (disabled) {
      addButton.textContent = 'Unavailable';
    } else {
      addButton.append(
        makeElement('span', 'add-product-icon', '+'),
        makeElement('span', '', 'Add to order'),
      );
    }
    addButton.addEventListener('click', () => {
      const selectedPizzaIds = selections.map((select) => Number(select.value));
      addProductToCart(product, isCombo ? selectedPizzaIds : undefined);
    });
    card.append(addButton);
    container.append(card);
  });
  syncOrderCreationControls();
}

function getCartItemVariation(item) {
  if (isBarkadaComboProduct(item.product)) {
    const selectedNames = item.selectedPizzaIds.map((id) => {
      const pizza = productCatalog.find((product) => product.id === id);
      return pizza ? getPizzaProductDisplay(pizza).name : '';
    });
    return `Pizzas: ${selectedNames.join(' + ')}`;
  }
  return getPizzaProductDisplay(item.product).variation;
}

function renderCart() {
  const container = $('#cartItems');
  container.replaceChildren();
  cartItems.forEach((item, index) => {
    const row = makeElement('div', 'cart-line');
    const detail = makeElement('div', 'cart-line-detail');
    const display = getPizzaProductDisplay(item.product);
    detail.append(makeElement('strong', '', display.name));
    const variation = getCartItemVariation(item);
    if (variation) detail.append(makeElement('small', 'item-variation', variation));
    detail.append(makeElement(
      'small',
      'cart-unit-price',
      `${formatCents(centsFromValue(item.product.price))} each`,
    ));

    const controls = makeElement('div', 'cart-line-controls');
    if (isBarkadaComboProduct(item.product)) {
      controls.append(makeElement('span', 'cart-quantity', 'Qty 1'));
    } else {
      const decrease = makeElement('button', 'quantity-button', '−');
      decrease.type = 'button';
      decrease.setAttribute('aria-label', `Decrease quantity of ${display.name}`);
      decrease.dataset.disabled = String(item.quantity <= 1);
      decrease.addEventListener('click', () => changeCartQuantity(index, -1));
      controls.append(decrease);
      controls.append(makeElement('span', 'cart-quantity', String(item.quantity)));
      const increase = makeElement('button', 'quantity-button', '+');
      increase.type = 'button';
      increase.setAttribute('aria-label', `Increase quantity of ${display.name}`);
      increase.addEventListener('click', () => changeCartQuantity(index, 1));
      controls.append(increase);
    }
    const unitCents = centsFromValue(item.product.price);
    const lineTotal = unitCents * BigInt(item.quantity);
    controls.append(makeElement('strong', 'cart-line-total', formatCents(lineTotal)));
    const remove = makeElement('button', 'text-action cart-remove-button', 'Remove');
    remove.type = 'button';
    remove.setAttribute('aria-label', `Remove ${display.name} from the order`);
    remove.addEventListener('click', () => removeCartItem(index));
    controls.append(remove);
    row.append(detail, controls);
    container.append(row);
  });

  const totalCents = cartItems.reduce((sum, item) => {
    return sum + centsFromValue(item.product.price) * BigInt(item.quantity);
  }, 0n);
  setText('#cartTotal', formatCents(totalCents));
  $('#cartEmpty').hidden = cartItems.length > 0;
  syncOrderCreationControls();
}

function addProductToCart(product, selectedPizzaIds) {
  if (!product.is_available || orderCreationInProgress || orderCreationAttempt?.outcomeUnknown) return;
  if (isBarkadaComboProduct(product)) {
    const eligibleIds = new Set(productCatalog
      .filter((candidate) =>
        candidate.category === 'Pizza'
        && candidate.is_available
        && /\(Whole\)$/i.test(candidate.name))
      .map((candidate) => candidate.id));
    if (
      !Array.isArray(selectedPizzaIds)
      || selectedPizzaIds.length !== 2
      || selectedPizzaIds.some((id) => !eligibleIds.has(id))
    ) {
      showNewOrderMessage('Choose exactly two available whole pizzas for the Barkada Combo.');
      return;
    }
    cartItems.push({ product, quantity: 1, selectedPizzaIds: [...selectedPizzaIds] });
  } else {
    const existing = cartItems.find((item) => item.product.id === product.id);
    if (existing) existing.quantity += 1;
    else cartItems.push({ product, quantity: 1, selectedPizzaIds: [] });
  }
  showNewOrderMessage('');
  renderCart();
}

function changeCartQuantity(index, amount) {
  if (orderCreationInProgress || orderCreationAttempt?.outcomeUnknown || !cartItems[index]) return;
  const quantity = cartItems[index].quantity + amount;
  if (quantity < 1) return;
  cartItems[index].quantity = quantity;
  renderCart();
}

function removeCartItem(index) {
  if (orderCreationInProgress || orderCreationAttempt?.outcomeUnknown || !cartItems[index]) return;
  cartItems.splice(index, 1);
  renderCart();
}

function clearCart() {
  if (orderCreationAttempt?.outcomeUnknown || orderCreationInProgress) return;
  cartItems = [];
  showNewOrderMessage('');
  renderCart();
}

async function loadProductCatalog() {
  if (productCatalogLoaded || productCatalogLoading) return;
  productCatalogLoading = true;
  $('#productCatalogMessage').textContent = 'Loading products…';
  $('#productCatalogMessage').className = 'inline-message';
  $('#retryProductLoadButton').hidden = true;
  try {
    const products = await orderService.getProducts();
    if (!currentStaff) return;
    productCatalog = products;
    productCatalogLoaded = true;
    activeProductCategory = 'All';
    $('#productCatalogMessage').textContent = products.length ? '' : 'No products are available.';
    renderProductCategories();
    renderProductMenu();
  } catch (error) {
    if (handleStaffAuthorizationError(error)) return;
    $('#productCatalogMessage').textContent = `Unable to load products: ${error.message}`;
    $('#productCatalogMessage').className = 'inline-message';
    $('#retryProductLoadButton').hidden = false;
  } finally {
    productCatalogLoading = false;
  }
}

async function openNewOrderPanel() {
  if (!canCreateCashierOrder() || currentView === 'new-order') return;
  if (!setActiveView('new-order', { focus: false })) return;
  await loadProductCatalog();
  if (currentStaff && currentView === 'new-order') $('#productCategories button')?.focus();
}

function closeNewOrderPanel({ force = false } = {}) {
  if (!force && (orderCreationInProgress || orderCreationAttempt?.outcomeUnknown)) return;
  if (currentView === 'new-order') setActiveView('order-lookup', { focus: false });
}

function buildCashierOrderPayload() {
  const orderType = document.querySelector('input[name="newOrderType"]:checked');
  const paymentMethod = document.querySelector('input[name="newOrderPaymentMethod"]:checked');
  return {
    order_type: orderType?.value || '',
    payment_method: paymentMethod?.value || '',
    items: cartItems.map((item) => ({
      product_id: item.product.id,
      quantity: item.quantity,
      ...(item.selectedPizzaIds.length > 0
        ? { selected_pizza_ids: [...item.selectedPizzaIds] }
        : {}),
    })),
  };
}

function selectCreatedOrderForPayment(order, intendedPaymentMethod) {
  selectedOrderNumber = order.order_number;
  selectedOrder = order;
  $('#orderSearchInput').value = order.display_order_number ?? order.order_number;
  resetPaymentForm();
  const paymentMethod = document.querySelector(
    `input[name="paymentMethod"][value="${intendedPaymentMethod}"]`,
  );
  if (paymentMethod) {
    paymentMethod.checked = true;
    $('#cashFields').hidden = intendedPaymentMethod !== 'CASH';
    $('#gcashFields').hidden = intendedPaymentMethod !== 'GCASH';
  }
  renderOrderDetails(order);
  renderPendingQueue();
  setActiveView('payment-status', { focus: false });
}

async function createCashierOrder(event) {
  event.preventDefault();
  if (!canCreateCashierOrder() || orderCreationInProgress) return;

  if (!orderCreationAttempt) {
    if (!$('#newOrderForm').reportValidity()) return;
    if (cartItems.length === 0) {
      showNewOrderMessage('Add at least one product to the order.');
      return;
    }
    let idempotencyKey;
    try {
      idempotencyKey = createIdempotencyKey();
    } catch (error) {
      showNewOrderMessage(error.message);
      return;
    }
    orderCreationAttempt = {
      idempotencyKey,
      payload: buildCashierOrderPayload(),
      outcomeUnknown: false,
    };
  }

  const attempt = orderCreationAttempt;
  const wasRetry = attempt.outcomeUnknown;
  orderCreationInProgress = true;
  showNewOrderMessage(
    wasRetry ? 'Checking the same order request safely…' : 'Creating order…',
    'success',
  );
  syncOrderCreationControls();

  try {
    const order = await orderService.createCashierOrder(attempt.payload, attempt.idempotencyKey);
    const intendedPaymentMethod = attempt.payload.payment_method;
    orderCreationAttempt = null;
    cartItems = [];
    $('#newOrderForm').reset();
    renderCart();
    renderProductCategories();
    renderProductMenu();
    showNewOrderMessage('');
    closeNewOrderPanel({ force: true });
    selectCreatedOrderForPayment(order, intendedPaymentMethod);
    showLookupMessage(
      `Cashier order ${order.display_order_number ?? order.order_number} created and ready for payment.`,
      'success',
    );

    const refreshed = await updateDashboard();
    if (!refreshed && currentStaff) {
      currentOrders = [
        order,
        ...currentOrders.filter((candidate) => candidate.order_number !== order.order_number),
      ];
      renderDashboardOrders(currentOrders);
    }
  } catch (error) {
    if (error.status === 401) {
      orderCreationAttempt = null;
      handleStaffAuthorizationError(error);
    } else if (error.outcomeUnknown) {
      attempt.outcomeUnknown = true;
      showNewOrderMessage(
        `${error.message} The result is uncertain; retry to check this same order request.`,
      );
    } else {
      orderCreationAttempt = null;
      showNewOrderMessage(error.message);
    }
  } finally {
    orderCreationInProgress = false;
    syncOrderCreationControls();
  }
}

function renderDashboardOrders(orders) {
  currentOrders = orders;
  const pending = orders.filter((order) => order.payment_status === 'PENDING');
  const paid = orders.filter((order) => order.payment_status === 'PAID');
  setText('#metricTotalOrders', String(orders.length));
  setText('#metricPending', String(pending.length));
  setText('#metricPaid', String(paid.length));
  renderPendingQueue();
  renderReadyCollectionQueue();
  renderHistory(orders);
}

function updatePendingQueueFilterButtons() {
  $('#pendingQueueFilters').querySelectorAll('[data-pending-filter]').forEach((button) => {
    const active = button.dataset.pendingFilter === pendingQueueTypeFilter;
    button.classList.toggle('is-active', active);
    button.setAttribute('aria-pressed', String(active));
  });
}

function renderPendingQueue(unavailableMessage = '') {
  const pendingOrders = filterPendingOrders(currentOrders);
  const filteredOrders = filterPendingOrders(currentOrders, pendingQueueTypeFilter);
  const container = $('#pendingOrderList');
  container.replaceChildren();
  setText('#pendingQueueCount', unavailableMessage ? '—' : String(pendingOrders.length));
  updatePendingQueueFilterButtons();

  filteredOrders.forEach((order) => {
    const displayNumber = order.display_order_number ?? order.order_number;
    const selected = order.order_number === selectedOrderNumber;
    const button = makeElement(
      'button',
      `pending-order-card${selected ? ' is-selected' : ''}`,
    );
    button.type = 'button';
    button.setAttribute('aria-pressed', String(selected));
    button.setAttribute(
      'aria-label',
      `Open order ${displayNumber}, ${dateTime(order.created_at)}, ${currency(order.total)}`,
    );

    const top = makeElement('span', 'pending-order-top');
    top.append(makeElement('strong', 'pending-order-number', `#${displayNumber}`));
    top.append(makeStatus(order.payment_status));
    button.append(top);

    const meta = makeElement('span', 'pending-order-meta');
    meta.append(makeElement(
      'span',
      '',
      order.order_type === 'DINE_IN' ? 'Dine In' : 'Takeout',
    ));
    meta.append(makeElement('span', '', dateTime(order.created_at)));
    button.append(meta);

    const itemSummary = order.items.length > 0
      ? order.items.map((item) =>
        `${item.quantity} × ${item.name}${item.variation ? ` (${item.variation})` : ''}`)
        .join(' · ')
      : 'Item details unavailable';
    button.append(makeElement('span', 'pending-order-items', itemSummary));
    button.append(makeElement('strong', 'pending-order-total', currency(order.total)));
    button.addEventListener('click', () => {
      void loadOrder(order.order_number, displayNumber);
    });
    container.append(button);
  });

  const message = unavailableMessage
    || (pendingOrders.length === 0
      ? 'No pending orders.'
      : (filteredOrders.length === 0 ? 'No pending orders match this filter.' : ''));
  $('#pendingQueueMessage').textContent = message;
  $('#pendingQueueMessage').hidden = filteredOrders.length > 0 && !unavailableMessage;
}

function renderReadyCollectionQueue(unavailableMessage = '') {
  const readyOrders = filterReadyCollectionOrders(currentOrders);
  const container = $('#readyCollectionList');
  container.replaceChildren();
  setText('#readyCollectionCount', unavailableMessage ? '—' : String(readyOrders.length));

  readyOrders.forEach((order) => {
    const card = makeElement('article', 'ready-collection-card');
    const heading = makeElement('div', 'ready-collection-card-heading');
    heading.append(makeElement(
      'strong',
      'ready-collection-number',
      formatCollectionOrderLabel(order),
    ));
    heading.append(makeElement('span', 'ready-collection-status', 'READY'));
    card.append(heading);

    const details = makeElement('p', 'ready-collection-details');
    details.textContent = `${order.order_type === 'DINE_IN' ? 'Dine In' : 'Takeout'} · ${dateTime(order.created_at)}`;
    card.append(details);

    const button = makeElement(
      'button',
      'button button-primary ready-collection-action',
      'MARK AS COLLECTED',
    );
    button.type = 'button';
    button.disabled = collectionAction.requestInProgress;
    button.dataset.collectOrder = 'true';
    button.addEventListener('click', () => openCollectionConfirmation(order));
    card.append(button);
    container.append(card);
  });

  const empty = $('#readyCollectionEmpty');
  empty.textContent = unavailableMessage || 'No orders waiting for collection.';
  empty.hidden = readyOrders.length > 0 && !unavailableMessage;
}

function openCollectionConfirmation(order) {
  if (collectionAction.requestInProgress) return;
  pendingCollectionOrderNumber = order.order_number;
  const label = formatCollectionOrderLabel(order);
  setText(
    '#collectionConfirmOrder',
    order.display_order_number == null ? label : `Order ${label}`,
  );
  $('#collectionConfirmDialog').hidden = false;
  $('#confirmCollectionButton').focus();
}

function closeCollectionConfirmation() {
  if (collectionAction.requestInProgress) return;
  $('#collectionConfirmDialog').hidden = true;
  pendingCollectionOrderNumber = null;
}

async function confirmCollection() {
  if (collectionAction.requestInProgress || !pendingCollectionOrderNumber) return;

  const order = currentOrders.find(
    (candidate) => candidate.order_number === pendingCollectionOrderNumber,
  );
  if (
    !order
    || order.order_status !== 'READY'
    || order.payment_status !== 'PAID'
  ) {
    closeCollectionConfirmation();
    showReadyCollectionMessage(
      'This order is no longer eligible for collection. Refreshing the order list.',
      'error',
    );
    await updateDashboard({
      preserveOnError: true,
      refreshErrorMessage: 'The order list could not be refreshed to verify collection eligibility.',
      showReceiptRefreshNotice: false,
      refreshMetrics: false,
    });
    return;
  }

  try {
    await collectionAction.confirm(order, true);
  } catch (error) {
    showReadyCollectionMessage(
      `Unable to refresh orders after the collection request: ${error.message}`,
      'error',
    );
  } finally {
    closeCollectionConfirmation();
  }
}

function updateHistoryStatusButtons() {
  $('#historyStatusFilters').querySelectorAll('[data-history-status]').forEach((button) => {
    const active = button.dataset.historyStatus === historyPaymentStatusFilter;
    button.classList.toggle('is-active', active);
    button.setAttribute('aria-pressed', String(active));
  });
}

async function updateDashboard({
  preserveOnError = false,
  refreshErrorMessage = PAYMENT_REFRESH_ERROR_MESSAGE,
  showReceiptRefreshNotice = true,
  refreshMetrics = true,
} = {}) {
  if (!currentStaff) return false;
  if (preserveOnError) {
    lastOrderRefreshContext = { refreshErrorMessage, showReceiptRefreshNotice, refreshMetrics };
  }
  if (refreshMetrics) void settledTodayKpi.refresh();
  const status = $('#orderDataMessage');
  status.textContent = 'Loading orders from the backend…';
  if (!preserveOnError) {
    $('#historyEmpty').textContent = 'Loading orders…';
    $('#historyEmpty').hidden = false;
    $('#historyRows').replaceChildren();
    setText('#metricTotalOrders', '—');
    setText('#metricPending', '—');
    setText('#metricPaid', '—');
    setText('#pendingQueueCount', '—');
    $('#pendingQueueMessage').textContent = 'Loading pending orders…';
    $('#pendingQueueMessage').hidden = false;
    $('#pendingOrderList').replaceChildren();
    setText('#readyCollectionCount', '—');
    $('#readyCollectionEmpty').textContent = 'Loading ready orders…';
    $('#readyCollectionEmpty').hidden = false;
    $('#readyCollectionList').replaceChildren();
  }

  let orders;
  try {
    orders = await orderService.getOrders();
  } catch (error) {
    if (error.status === 401) {
      currentStaff = null;
      settledTodayKpi.stop();
      updateNavigationAccess();
      setActiveView('order-lookup', { focus: false });
      $('#orderRefreshRetry').hidden = true;
      $('#receiptRefreshNotice').hidden = true;
      $('#dashboardView').hidden = true;
      $('#authView').hidden = false;
      $('#welcomeScreen').hidden = true;
      $('#loginScreen').hidden = false;
      $('#loginError').textContent = 'Your staff session expired. Please sign in again.';
      $('#loginError').hidden = false;
      return false;
    }
    status.textContent = `Unable to load orders: ${error.message}`;
    if (preserveOnError) {
      const message = `${refreshErrorMessage} ${error.message}`;
      $('#orderRefreshMessage').textContent = message;
      $('#orderRefreshRetry').hidden = false;
      if (showReceiptRefreshNotice) {
        $('#receiptRefreshMessage').textContent = message;
        $('#receiptRefreshNotice').hidden = false;
      }
    } else {
      currentOrders = [];
      renderPendingQueue(`Pending orders are unavailable: ${error.message}`);
      renderReadyCollectionQueue(`Ready orders are unavailable: ${error.message}`);
      $('#historyEmpty').textContent = 'Order history is unavailable.';
    }
    return false;
  }

  status.textContent = '';
  $('#orderRefreshRetry').hidden = true;
  $('#receiptRefreshNotice').hidden = true;
  renderDashboardOrders(orders);
  return true;
}

async function retryOrderRefresh(button, refreshContext = lastOrderRefreshContext) {
  if (button.disabled) return;
  button.disabled = true;
  try {
    const refreshed = await updateDashboard({
      ...refreshContext,
      preserveOnError: true,
    });
    if (refreshed) showLookupMessage('Order list refreshed.', 'success');
  } finally {
    button.disabled = false;
  }
}

async function refreshOrderHistory(button) {
  if (button.disabled) return;
  button.disabled = true;
  try {
    const refreshed = await updateDashboard();
    if (refreshed) showHistorySyncToast();
  } finally {
    button.disabled = false;
  }
}

function showHistorySyncToast() {
  const toast = $('#historySyncToast');
  if (historySyncToastTimer !== null) window.clearTimeout(historySyncToastTimer);
  toast.hidden = false;
  historySyncToastTimer = window.setTimeout(() => {
    toast.hidden = true;
    historySyncToastTimer = null;
  }, 2600);
}

async function refreshReadyCollection(button) {
  if (button.disabled) return;
  button.disabled = true;
  try {
    const refreshed = await updateDashboard({
      preserveOnError: true,
      refreshErrorMessage: 'Ready orders could not be refreshed.',
      showReceiptRefreshNotice: false,
      refreshMetrics: false,
    });
    if (refreshed) showReadyCollectionMessage('Ready orders refreshed.', 'success');
  } finally {
    button.disabled = false;
  }
}

function renderHistory(orders) {
  const filtered = filterOrderHistory(orders, {
    query: $('#historySearchInput').value,
    paymentStatus: historyPaymentStatusFilter,
    orderType: $('#historyOrderTypeFilter').value,
  })
    .sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
  const tbody = $('#historyRows');
  tbody.replaceChildren();

  filtered.forEach((order) => {
    const row = document.createElement('tr');
    const displayNumber = order.display_order_number ?? order.order_number;
    const number = makeElement('button', 'table-order-link history-order-number', `#${displayNumber}`);
    number.type = 'button';
    number.setAttribute('aria-label', `Open order ${displayNumber} from ${dateTime(order.created_at)}`);
    number.addEventListener('click', () => openHistoricalOrder(order));

    const orderCell = makeElement('td');
    orderCell.dataset.label = 'Order';
    orderCell.append(number);
    row.append(orderCell);
    const dateCell = makeElement('td', 'date-cell', dateTime(order.created_at));
    dateCell.dataset.label = 'Date & time';
    row.append(dateCell);
    const typeCell = makeElement('td');
    typeCell.dataset.label = 'Type';
    const typeLabel = order.order_type === 'DINE_IN' ? 'Dine In' : 'Take Out';
    const typeContent = makeElement('span', 'history-type-label');
    typeContent.append(makeHistoryTypeIcon(order.order_type), makeElement('span', '', typeLabel));
    typeCell.append(typeContent);
    row.append(typeCell);
    const methodCell = makeElement('td', '', order.payment_method || '—');
    methodCell.dataset.label = 'Method';
    row.append(methodCell);
    const amountCell = makeElement('td', 'amount-cell', currency(order.total));
    amountCell.dataset.label = 'Amount';
    row.append(amountCell);

    const statusCell = makeElement('td');
    statusCell.dataset.label = 'Status';
    statusCell.append(makeStatus(order.payment_status));
    row.append(statusCell);

    const actionCell = makeElement('td');
    actionCell.dataset.label = 'Details';
    const viewButton = makeElement('button', 'text-action history-view-button');
    viewButton.type = 'button';
    viewButton.setAttribute(
      'aria-label',
      canManageStaff(currentStaff)
        ? `View payment record for order ${displayNumber}`
        : `Open order ${displayNumber} in payment status`,
    );
    viewButton.append(
      makeElement('span', '', 'View'),
      makeElement('span', 'history-view-arrow', '→'),
    );
    viewButton.lastElementChild.setAttribute('aria-hidden', 'true');
    viewButton.addEventListener('click', () => {
      if (canManageStaff(currentStaff)) {
        void openPaymentRecord(order, viewButton);
      } else {
        openHistoricalOrder(order);
      }
    });
    actionCell.append(viewButton);
    row.append(actionCell);
    tbody.append(row);
  });
  $('#historyEmpty').hidden = filtered.length !== 0;
  if (filtered.length === 0) {
    $('#historyEmpty').textContent = orders.length === 0
      ? 'No orders have been submitted yet.'
      : 'No orders match this search.';
  }
}

function makeHistoryTypeIcon(orderType) {
  const svgNamespace = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(svgNamespace, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.8');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');

  const paths = orderType === 'DINE_IN'
    ? ['M5 3v7m-2-7v4a2 2 0 0 0 4 0V3m-2 7v11m8-18c-2 2-2 6 0 8h2V3v18']
    : ['M4 8h16l-1 13H5L4 8Z', 'M9 8V6a3 3 0 0 1 6 0v2'];
  paths.forEach((pathData) => {
    const path = document.createElementNS(svgNamespace, 'path');
    path.setAttribute('d', pathData);
    svg.append(path);
  });
  return svg;
}

function renderPaymentRecord(order) {
  const displayNumber = order.display_order_number ?? order.order_number;
  const verifiedPayment = getVerifiedPaymentRecord(order);
  const isVerified = Boolean(verifiedPayment);

  setText('#paymentRecordTitle', `Payment record · Order #${displayNumber}`);
  const status = $('#paymentRecordStatus');
  status.className = `payment-record-status ${isVerified ? 'is-verified' : 'is-unverified'}`;
  status.textContent = isVerified
    ? 'Verified payment'
    : order.payment_status === 'PAID'
      ? 'Record unavailable'
      : 'No payment recorded';
  setText(
    '#paymentRecordMessage',
    isVerified
      ? 'Read-only payment details from the verified order record.'
      : order.payment_status === 'PAID'
        ? 'This order is marked PAID, but no verified payment record was returned by the order service.'
        : 'No verified payment has been recorded for this order.',
  );

  const details = $('#paymentRecordDetails');
  details.replaceChildren();
  const serviceType = order.order_type === 'DINE_IN'
    ? 'Dine In'
    : order.order_type === 'TAKE_OUT'
      ? 'Take Out'
      : 'Not available';
  const paymentMethod = verifiedPayment?.payment_method === 'CASH'
    ? 'Cash'
    : verifiedPayment?.payment_method === 'GCASH'
      ? 'GCash'
      : 'Not available';
  [
    ['Order number', `#${displayNumber}`],
    ['Order date', dateTime(order.created_at)],
    ['Service type', serviceType],
    ['Payment method', isVerified ? paymentMethod : 'Not available'],
    ['Total settled', isVerified ? currency(verifiedPayment.amount) : 'Not settled'],
  ].forEach(([label, value]) => {
    const field = makeElement('div', 'payment-record-field');
    field.append(makeElement('dt', '', label), makeElement('dd', '', value));
    details.append(field);
  });
  const paymentHistory = $('#paymentRecordHistory');
  paymentHistory.replaceChildren(renderPaymentHistory(order));
}

async function openPaymentRecord(order, trigger) {
  if (!canManageStaff(currentStaff)) return;
  const dialog = $('#paymentRecordDialog');
  const dialogContent = dialog.querySelector('[role="dialog"]');
  const requestId = ++paymentRecordRequestId;
  paymentRecordTrigger = trigger;
  dialog.hidden = false;
  dialogContent.setAttribute('aria-busy', 'true');
  setText('#paymentRecordTitle', 'Loading payment record…');
  setText('#paymentRecordStatus', 'Loading record…');
  $('#paymentRecordStatus').className = 'payment-record-status is-loading';
  setText('#paymentRecordMessage', 'Loading the selected order’s payment record…');
  $('#paymentRecordDetails').replaceChildren();
  $('#paymentRecordHistory').replaceChildren();
  $('#paymentRecordIconCloseButton').focus();

  try {
    const detailedOrder = await orderService.getAdminPaymentRecord(order.order_number);
    if (
      requestId !== paymentRecordRequestId
      || dialog.hidden
      || !canManageStaff(currentStaff)
    ) return;
    if (!detailedOrder) throw new Error('No matching order was returned.');
    renderPaymentRecord(detailedOrder);
  } catch (error) {
    if (
      requestId !== paymentRecordRequestId
      || dialog.hidden
      || !canManageStaff(currentStaff)
    ) return;
    if (handleStaffAuthorizationError(error)) {
      closePaymentRecord({ restoreFocus: false });
      return;
    }
    setText('#paymentRecordStatus', 'Record unavailable');
    $('#paymentRecordStatus').className = 'payment-record-status is-unverified';
    setText('#paymentRecordMessage', `Unable to load payment record: ${error.message}`);
  } finally {
    if (requestId === paymentRecordRequestId && !dialog.hidden) {
      dialogContent.setAttribute('aria-busy', 'false');
    }
  }
}

function closePaymentRecord({ restoreFocus = true } = {}) {
  const dialog = $('#paymentRecordDialog');
  if (dialog.hidden) return;
  dialog.hidden = true;
  dialog.querySelector('[role="dialog"]').setAttribute('aria-busy', 'false');
  paymentRecordRequestId += 1;
  const trigger = paymentRecordTrigger;
  paymentRecordTrigger = null;
  if (restoreFocus && trigger?.isConnected && !trigger.disabled) trigger.focus();
}

function trapPaymentRecordFocus(event) {
  if (event.key === 'Escape') {
    event.preventDefault();
    closePaymentRecord();
    return true;
  }
  if (event.key !== 'Tab') return false;

  const dialog = $('#paymentRecordDialog').querySelector('[role="dialog"]');
  const focusable = [...dialog.querySelectorAll('button:not([disabled])')]
    .filter((element) => !element.closest('[hidden]'));
  if (focusable.length === 0) {
    event.preventDefault();
    dialog.focus();
    return true;
  }
  const first = focusable[0];
  const last = focusable[focusable.length - 1];
  if (event.shiftKey && (document.activeElement === first || !dialog.contains(document.activeElement))) {
    event.preventDefault();
    last.focus();
    return true;
  }
  if (!event.shiftKey && (document.activeElement === last || !dialog.contains(document.activeElement))) {
    event.preventDefault();
    first.focus();
    return true;
  }
  return false;
}

function openHistoricalOrder(order) {
  setActiveView('order-lookup', { focus: false });
  void loadOrder(order.order_number, order.display_order_number ?? order.order_number);
}

function makeStatus(status) {
  const normalized = status === 'PAID' ? 'PAID' : 'PENDING';
  const statusPill = makeElement('span', `status-pill ${normalized.toLocaleLowerCase()}`);
  if (normalized === 'PAID') {
    const dot = makeElement('span', 'status-dot');
    dot.setAttribute('aria-hidden', 'true');
    statusPill.append(dot);
  }
  statusPill.append(normalized);
  return statusPill;
}

function renderPaymentHistory(order) {
  const section = makeElement('section', 'payment-history');
  section.append(makeElement('h3', '', 'Payment history'));
  if (!order.payment_history || order.payment_history.length === 0) {
    section.append(makeElement('p', '', 'No payment has been recorded.'));
    return section;
  }
  order.payment_history.forEach((payment) => {
    const row = makeElement('div', 'payment-history-row');
    const detail = makeElement('span');
    detail.append(makeElement('strong', '', payment.payment_method));
    detail.append(makeElement('small', '', dateTime(payment.paid_at || payment.created_at)));
    detail.append(makeElement('small', '', payment.payment_status));
    if (payment.reference_number) {
      detail.append(makeElement('small', '', `Reference ${payment.reference_number}`));
    }
    if (payment.recorded_by_staff_user_id != null) {
      detail.append(makeElement('small', '', `Recorded by staff #${payment.recorded_by_staff_user_id}`));
    }
    row.append(detail);
    const amountDetail = makeElement('span');
    amountDetail.append(makeElement('strong', '', currency(payment.amount)));
    if (payment.payment_method === 'CASH') {
      amountDetail.append(makeElement('small', '', `Received ${currency(payment.amount_received || 0)}`));
      amountDetail.append(makeElement('small', '', `Change ${currency(payment.change_amount || 0)}`));
    }
    row.append(amountDetail);
    section.append(row);
  });
  return section;
}

function showPaymentReceipt(order, payment) {
  const receiptKey = String(payment.id);
  if (order.payment_status !== 'PAID' || receiptTransactions.has(receiptKey)) return;
  receiptTransactions.add(receiptKey);

  setText('#receiptOrderNumber', order.display_order_number ?? order.order_number);
  setText('#receiptDateTime', dateTime(payment.paid_at));
  setText('#receiptOrderType', order.order_type === 'DINE_IN' ? 'Dine In' : 'Take Out');
  setText('#receiptCashier', `${currentStaff.display_name} · ${currentStaff.username}`);
  const vatBreakdown = calculateVatInclusiveBreakdown(order.total);
  setText('#receiptVatableSales', currency(vatBreakdown.vatableSales));
  setText('#receiptVat', currency(vatBreakdown.vat));
  setText('#receiptTotal', currency(vatBreakdown.total));
  setText('#receiptPaymentMethod', payment.payment_method === 'CASH' ? 'Cash' : 'GCash');

  const cashPayment = payment.payment_method === 'CASH';
  $('#receiptCashReceivedRow').hidden = !cashPayment;
  $('#receiptChangeRow').hidden = !cashPayment;
  if (cashPayment) {
    setText('#receiptCashReceived', currency(payment.amount_received));
    setText('#receiptChange', currency(payment.change_amount));
  }

  const items = $('#receiptItems');
  items.replaceChildren();
  order.items.forEach((item) => {
    const row = document.createElement('tr');
    const nameCell = makeElement('td');
    nameCell.append(makeElement('strong', '', item.name));
    if (item.variation) nameCell.append(makeElement('small', 'receipt-variation', item.variation));
    row.append(nameCell);
    row.append(makeElement('td', 'receipt-numeric', String(item.quantity)));
    row.append(makeElement('td', 'receipt-numeric', currency(item.unitPrice)));
    row.append(makeElement('td', 'receipt-numeric', currency(item.subtotal)));
    items.append(row);
  });

  $('#receiptDialog').hidden = false;
  $('#receiptCloseButton').focus();
}

function closePaymentReceipt() {
  $('#receiptDialog').hidden = true;
  $('#orderSearchInput').focus();
}

function renderOrderDetails(order) {
  const container = $('#orderDetails');
  container.className = 'order-details';
  container.replaceChildren();
  $('#paymentEntryEmpty').hidden = true;

  const header = makeElement('div', 'order-detail-header');
  const identity = makeElement('div');
  identity.append(makeElement('p', 'eyebrow', 'ORDER DETAILS'));
  identity.append(makeElement(
  'h3',
  'order-number',
  order.display_order_number ?? order.order_number
));
  header.append(identity);
  header.append(makeStatus(order.payment_status));
  container.append(header);

  const meta = makeElement('div', 'order-meta');
  [
    ['Date & time', dateTime(order.created_at)],
    ['Order type', order.order_type === 'DINE_IN' ? 'Dine In' : 'Take Out'],
    ['Payment method', order.payment_method || 'Not selected'],
  ].forEach(([label, value]) => {
    const item = makeElement('div', 'meta-item');
    item.append(makeElement('span', '', label));
    item.append(makeElement('strong', '', value));
    meta.append(item);
  });
  container.append(meta);

  const itemsHeading = makeElement('h3', 'items-heading', 'Ordered products');
  container.append(itemsHeading);
  const tableWrap = makeElement('div', 'items-table-wrap');
  const table = document.createElement('table');
  table.className = 'items-table';
  const thead = document.createElement('thead');
  const headingRow = document.createElement('tr');
  ['Product', 'Qty', 'Unit price', 'Subtotal'].forEach((label) => headingRow.append(makeElement('th', '', label)));
  thead.append(headingRow);
  table.append(thead);
  const tbody = document.createElement('tbody');
  order.items.forEach((item) => {
    const row = document.createElement('tr');
    const product = makeElement('td');
    product.append(makeElement('strong', '', item.name));
    if (item.variation) product.append(makeElement('small', 'item-variation', item.variation));
    row.append(product);
    row.append(makeElement('td', 'numeric-cell', String(item.quantity)));
    row.append(makeElement('td', 'numeric-cell', currency(item.unitPrice)));
    row.append(makeElement('td', 'numeric-cell', currency(item.subtotal)));
    tbody.append(row);
  });
  table.append(tbody);
  tableWrap.append(table);
  container.append(tableWrap);

  const totals = makeElement('div', 'order-totals');
  const subtotal = makeElement('div', 'total-row');
  subtotal.append(makeElement('span', '', 'Subtotal'));
  subtotal.append(makeElement('strong', '', currency(order.subtotal)));
  const total = makeElement('div', 'total-row grand-total');
  total.append(makeElement('span', '', 'Total due'));
  total.append(makeElement('strong', '', currency(order.total)));
  totals.append(subtotal, total);
  container.append(totals);

  const hasAttemptForOrder = paymentAttempt.currentAttempt?.orderNumber === order.order_number;
  if (order.payment_status === 'PENDING' || hasAttemptForOrder) {
    $('#paymentForm').hidden = false;
    $('#paymentSuccess').hidden = true;
    setText('#amountDue', currency(order.total));
  } else {
    $('#paymentForm').hidden = true;
    $('#paymentSuccess').hidden = false;
    $('#paymentSuccess').replaceChildren(
      makeElement('strong', '', 'Payment already recorded'),
      makeElement('span', '', `${order.display_order_number ?? order.order_number} is PAID.`),
    );
  }
  refreshPaymentReadiness();
}

function showEmptyOrderDetails() {
  selectedOrder = null;
  selectedOrderNumber = null;
  $('#paymentEntryEmpty').hidden = false;
  const container = $('#orderDetails');
  container.className = 'order-details empty-state';
  container.replaceChildren(
    makeElement('div', 'empty-icon', '⌕'),
    makeElement('strong', '', 'No order selected'),
    makeElement('span', '', 'Use Order Lookup to find an order or select one from the pending queue.'),
  );
  $('#paymentForm').hidden = true;
  $('#paymentSuccess').hidden = true;
  renderPendingQueue();
  refreshPaymentReadiness();
}

function renderLookupCandidates(orders, query) {
  const container = $('#lookupCandidates');
  const rows = $('#lookupCandidateRows');
  rows.replaceChildren();
  $('#lookupCandidatesMessage').textContent =
    `More than one order matches ${query}. Choose the order using its date and details.`;

  orders.forEach((order) => {
    const displayNumber = order.display_order_number ?? order.order_number;
    const button = makeElement('button', 'lookup-candidate');
    button.type = 'button';
    button.setAttribute(
      'aria-label',
      `Open order ${displayNumber}, ${dateTime(order.created_at)}, ${currency(order.total)}`,
    );
    button.append(makeElement('strong', '', `Order #${displayNumber}`));
    button.append(makeElement(
      'span',
      '',
      `${dateTime(order.created_at)} · ${order.order_type === 'DINE_IN' ? 'Dine In' : 'Take Out'} · ${order.payment_method || 'Method not selected'}`,
    ));
    button.append(makeElement('strong', 'lookup-candidate-total', currency(order.total)));
    button.addEventListener('click', () => {
      container.hidden = true;
      void loadOrder(order.order_number, query);
    });
    rows.append(button);
  });
  container.hidden = orders.length < 2;
}

async function findOrderFromInput(value) {
  const query = String(value ?? '').trim();
  if (!query || !currentStaff || !$('#paymentConfirmDialog').hidden) return;

  const requestId = ++orderSearchResolutionRequestId;
  const normalizedQuery = query.replace(/^#/, '').toUpperCase();
  const knownInternalOrder = currentOrders.some(
    (order) => String(order.order_number).toUpperCase() === normalizedQuery,
  );

  $('#lookupCandidates').hidden = true;
  if (!knownInternalOrder) {
    orderLookupRequestId += 1;
    orderLookupInProgress = true;
    resetPaymentForm();
    showEmptyOrderDetails();
    showLookupMessage('Refreshing order numbers…', 'success');
    try {
      const orders = await orderService.getOrders();
      if (requestId !== orderSearchResolutionRequestId || !currentStaff) return;
      renderDashboardOrders(orders);
    } catch (error) {
      if (requestId !== orderSearchResolutionRequestId || !currentStaff) return;
      orderLookupInProgress = false;
      refreshPaymentReadiness();
      if (handleStaffAuthorizationError(error)) return;
      showLookupMessage(`Unable to refresh orders: ${error.message}`);
      return;
    }
  }

  if (requestId !== orderSearchResolutionRequestId || !currentStaff) return;
  const matches = findOrdersByIdentifier(currentOrders, query);
  if (matches.length > 1) {
    orderLookupRequestId += 1;
    orderLookupInProgress = false;
    $('#lookupCandidates').hidden = true;
    resetPaymentForm();
    showEmptyOrderDetails();
    renderLookupCandidates(matches, query);
    showLookupMessage('Several orders use that daily number. Select the matching date and details above.');
    return;
  }

  $('#lookupCandidates').hidden = true;
  const orderNumber = matches.length === 1 ? matches[0].order_number : query;
  await loadOrder(orderNumber, query);
}

function resetPaymentForm() {
  $('#paymentForm').reset();
  $('#cashFields').hidden = true;
  $('#gcashFields').hidden = true;
  $('#cashError').textContent = '';
  $('#gcashError').textContent = '';
  $('#cashReceived').required = false;
  $('#gcashReference').required = false;
  setText('#cashChange', currency(0));
  $('#reviewPaymentButton').disabled = true;
  $('#paymentForm').querySelectorAll('input').forEach((input) => {
    input.disabled = false;
  });
}

async function loadOrder(orderNumber, searchLabel = orderNumber) {
  if (!currentStaff || !$('#paymentConfirmDialog').hidden) return;
  $('#orderSearchInput').value = searchLabel;
  $('#lookupCandidates').hidden = true;
  const requestId = ++orderLookupRequestId;
  orderLookupInProgress = true;
  resetPaymentForm();
  showEmptyOrderDetails();
  showLookupMessage('Searching backend orders…', 'success');
  try {
    const order = await orderService.findOrder(orderNumber);
    if (requestId !== orderLookupRequestId || !currentStaff) return;
    if (!order) {
      showLookupMessage(`No order found for “${orderNumber}”.`);
      return;
    }
    selectedOrderNumber = order.order_number;
    selectedOrder = order;
    renderPendingQueue();
    showLookupMessage(`Order ${order.display_order_number ?? order.order_number} loaded.`, 'success');
    renderOrderDetails(order);
    setActiveView('payment-status', { focus: false });
  } catch (error) {
    if (requestId !== orderLookupRequestId || !currentStaff) return;
    showLookupMessage(`Unable to search orders: ${error.message}`);
  } finally {
    if (requestId === orderLookupRequestId) {
      orderLookupInProgress = false;
      refreshPaymentReadiness();
    }
  }
}

function selectedMethod() {
  return $('input[name="paymentMethod"]:checked')?.value || '';
}

function centsFromValue(value) {
  const text = String(value ?? '');
  if (text.length > 32) return null;
  const match = text.match(/^(\d+)(?:\.(\d{1,2}))?$/);
  if (!match) return null;
  return BigInt(match[1]) * 100n + BigInt((match[2] || '').padEnd(2, '0'));
}

function formatCents(cents) {
  return `₱${cents / 100n}.${String(cents % 100n).padStart(2, '0')}`;
}

function createIdempotencyKey() {
  const cryptoApi = globalThis.crypto;
  if (!cryptoApi) {
    throw new Error('Secure request idempotency keys are unavailable in this browser.');
  }
  if (typeof cryptoApi.randomUUID === 'function') return cryptoApi.randomUUID();
  if (typeof cryptoApi.getRandomValues !== 'function') {
    throw new Error('Secure request idempotency keys are unavailable in this browser.');
  }
  const bytes = cryptoApi.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function refreshPaymentReadiness() {
  if (!currentStaff) return;
  const attempt = paymentAttempt.currentAttempt;
  const order = selectedOrder;
  const matchingAttempt = getPaymentAttemptForOrder(paymentAttempt, order?.order_number);
  const notice = $('#paymentAttemptNotice');
  if (attempt) {
    const matchesOrder = Boolean(matchingAttempt);
    notice.textContent = matchesOrder
      ? `Payment status for ${attempt.displayOrderNumber ?? attempt.orderNumber} is still being checked. Reviewing it will resume the same attempt; no new payment will be started.`
      : `An unresolved payment attempt exists for ${attempt.displayOrderNumber ?? attempt.orderNumber}. Load that order to safely check its status before recording another payment.`;
    notice.hidden = false;
    $('#reviewPaymentButton').textContent = matchesOrder
      ? 'Review previous attempt'
      : 'Record payment';
    $('#reviewPaymentButton').disabled = !matchesOrder || orderLookupInProgress;
    $('#paymentForm').querySelectorAll('input').forEach((input) => {
      input.disabled = true;
    });
    return;
  }
  notice.textContent = '';
  notice.hidden = true;
  $('#reviewPaymentButton').textContent = 'Record payment';
  $('#paymentForm').querySelectorAll('input').forEach((input) => {
    input.disabled = false;
  });
  const method = selectedMethod();
  let valid = Boolean(
    !orderLookupInProgress
    && order
    && order.payment_status === 'PENDING'
    && method,
  );
  $('#cashReceived').required = method === 'CASH';
  $('#gcashReference').required = method === 'GCASH';

  if (method === 'CASH') {
    const received = centsFromValue($('#cashReceived').value);
    const due = centsFromValue(order?.total_amount ?? order?.total);
    const enough = received !== null
      && received <= 999999999999n
      && due !== null
      && received >= due;
    $('#cashError').textContent = $('#cashReceived').value && !enough
      ? 'Enter a valid amount that covers the exact amount due.'
      : '';
    setText('#cashChange', enough ? formatCents(received - due) : currency(0));
    valid = valid && enough;
  } else if (method === 'GCASH') {
    const reference = $('#gcashReference').value.trim();
    const referenceValid = reference.length > 0 && [...reference].length <= 100;
    const manuallyVerified = $('#gcashManuallyVerified').checked;
    $('#gcashError').textContent = !referenceValid
      ? 'Enter a reference number of 1 to 100 characters.'
      : (!manuallyVerified ? 'Verify receipt through the authorized GCash account.' : '');
    valid = valid && referenceValid && manuallyVerified;
  }
  $('#reviewPaymentButton').disabled = !valid;
}

function showPaymentConfirmation(attempt, resumed = false) {
  const order = selectedOrder;
  const dueCents = centsFromValue(order?.total_amount ?? order?.total);
  const receivedCents = attempt.method === 'CASH'
    ? centsFromValue(attempt.amountReceived)
    : dueCents;
  const amountText = dueCents === null
    ? 'the current order total'
    : formatCents(dueCents);
  const text = attempt.method === 'CASH'
    ? `Order ${attempt.displayOrderNumber ?? attempt.orderNumber} · CASH · Due ${amountText} · Received ${receivedCents === null ? attempt.amountReceived : formatCents(receivedCents)} · Change ${dueCents === null || receivedCents === null ? 'calculated by the server' : formatCents(receivedCents - dueCents)}`
    : `Order ${attempt.displayOrderNumber ?? attempt.orderNumber} · GCASH · Amount ${amountText} · Reference ${attempt.referenceNumber}`;
  setText('#confirmDialogMessage', text);
  const message = $('#paymentConfirmError');
  message.textContent = resumed
    ? 'This is an unresolved previous payment attempt. Confirm only to safely check the same attempt using its original request and idempotency key.'
    : '';
  message.className = resumed ? 'field-error payment-attempt-message warning' : 'field-error payment-attempt-message';
  $('#paymentAttemptNotice').hidden = true;
  $('#confirmPaymentButton').textContent = resumed ? 'Check payment status' : 'Confirm payment';
  $('#confirmPaymentButton').disabled = false;
  $('#cancelPaymentButton').disabled = false;
  $('#paymentConfirmDialog').hidden = false;
  $('#confirmPaymentButton').focus();
}

async function openPaymentConfirmation(event) {
  event.preventDefault();
  if (
    !currentStaff
    || orderLookupInProgress
    || !selectedOrder
    || selectedOrderNumber !== selectedOrder.order_number
  ) return;
  const existingAttempt = paymentAttempt.currentAttempt;
  if (existingAttempt) {
    if (existingAttempt.orderNumber !== selectedOrder.order_number) {
      refreshPaymentReadiness();
      return;
    }
    if (paymentAttempt.requestInFlight) return;
    showPaymentConfirmation(existingAttempt, true);
    return;
  }
  refreshPaymentReadiness();
  if ($('#reviewPaymentButton').disabled) return;

  const order = selectedOrder;
  const method = selectedMethod();
  if (!order) return;
  const receivedCents = method === 'CASH'
    ? centsFromValue($('#cashReceived').value)
    : centsFromValue(order.total_amount ?? order.total);
  const dueCents = centsFromValue(order.total_amount ?? order.total);
  if (receivedCents === null || dueCents === null) return;
  let idempotencyKey;
  try {
    idempotencyKey = createIdempotencyKey();
  } catch (error) {
    showLookupMessage(error.message);
    return;
  }
  const attempt = {
  orderNumber: order.order_number,
  displayOrderNumber: order.display_order_number ?? order.order_number,
  method,
    amountReceived: method === 'CASH' ? $('#cashReceived').value.trim() : null,
    referenceNumber: method === 'GCASH' ? $('#gcashReference').value.trim() : null,
    gcashManuallyVerified: method === 'GCASH' && $('#gcashManuallyVerified').checked,
    idempotencyKey,
  };
  if (!paymentAttempt.begin(attempt)) return;
  showPaymentConfirmation(paymentAttempt.currentAttempt);
}

function closePaymentConfirmation() {
  if (!paymentAttempt.dismiss()) return false;
  $('#paymentConfirmDialog').hidden = true;
  const attempt = paymentAttempt.currentAttempt;
  const notice = $('#paymentAttemptNotice');
  if (attempt) {
    notice.textContent = `Payment status for ${attempt.displayOrderNumber ?? attempt.orderNumber} is still being checked. Reopen Review Payment for that order to safely retry the same attempt.`;
    notice.hidden = false;
    refreshPaymentReadiness();
  } else {
    notice.textContent = '';
    notice.hidden = true;
  }
  $('#reviewPaymentButton').focus();
  return true;
}

async function confirmPayment() {
  const attempt = paymentAttempt.currentAttempt;
  if (
    !currentStaff
    || !attempt
    || paymentAttempt.requestInFlight
    || orderLookupInProgress
    || selectedOrderNumber !== attempt.orderNumber
  ) return;
  const button = $('#confirmPaymentButton');
  if (button.disabled) return;
  const wasUncertain = paymentAttempt.outcomeUnknown;
  button.disabled = true;
  $('#cancelPaymentButton').disabled = true;
  button.textContent = wasUncertain ? 'Checking payment status…' : 'Recording payment…';
  const message = $('#paymentConfirmError');
  message.textContent = 'Payment request is in progress. Please wait; the confirmation cannot be closed while the result is pending.';
  message.className = 'field-error payment-attempt-message pending';
  let result;
  try {
    result = await paymentAttempt.submit(
      (payment) => orderService.recordPayment(payment.orderNumber, payment),
    );
  } catch (error) {
    paymentAttempt.markOutcomeUnknown();
    message.textContent =
      `${error.message} Payment status is still being checked. You may go back; reopening Review Payment will safely retry this same attempt.`;
    message.className = 'field-error payment-attempt-message warning';
    if (error.status === 401) {
      closePaymentConfirmation();
      await updateDashboard({ preserveOnError: true });
    }
    return;
  } finally {
    button.disabled = false;
    $('#cancelPaymentButton').disabled = false;
    button.textContent = paymentAttempt.outcomeUnknown
      ? 'Check payment status'
      : 'Confirm payment';
  }

  if (!result || !paymentAttempt.resolve()) return;
  $('#paymentConfirmDialog').hidden = true;
  $('#paymentConfirmError').textContent = '';
  $('#paymentAttemptNotice').textContent = '';
  $('#paymentAttemptNotice').hidden = true;
  selectedOrderNumber = result.order.order_number;
  selectedOrder = result.order;
  showLookupMessage(`Payment recorded for ${result.order.display_order_number ?? result.order.order_number}.`, 'success');
  renderOrderDetails(result.order);
  const existingOrderIndex = currentOrders.findIndex(
    (order) => order.order_number === result.order.order_number,
  );
  if (existingOrderIndex === -1) currentOrders.unshift(result.order);
  else currentOrders[existingOrderIndex] = result.order;
  renderDashboardOrders(currentOrders);
  showPaymentReceipt(result.order, result.payment);
  const refreshed = await updateDashboard({ preserveOnError: true });
  if (!refreshed && currentStaff) {
    showLookupMessage('Payment was recorded, but the order list needs to be refreshed.', 'error');
  }
}

function showLoginScreen() {
  $('#authView').hidden = false;
  $('#welcomeScreen').hidden = true;
  $('#loginScreen').hidden = false;
  $('#dashboardView').hidden = true;
  startAuthConnectivityChecks();
  $('#staffUsername').focus();
}

function showWelcomeScreen() {
  $('#staffLoginForm').reset();
  $('#staffPin').type = 'password';
  $('#togglePasswordButton').textContent = 'Show';
  $('#togglePasswordButton').setAttribute('aria-label', 'Show password');
  $('#togglePasswordButton').setAttribute('aria-pressed', 'false');
  clearLoginErrors();
  $('#authView').hidden = false;
  $('#welcomeScreen').hidden = false;
  $('#loginScreen').hidden = true;
  $('#dashboardView').hidden = true;
  startAuthConnectivityChecks();
  $('#staffLoginButton').focus();
}

function setLoginFieldError(input, messageElement, hasError) {
  input.setAttribute('aria-invalid', String(hasError));
  messageElement.hidden = !hasError;
}

function clearLoginErrors() {
  $('#loginError').hidden = true;
  $('#loginError').textContent = '';
  setLoginFieldError($('#staffUsername'), $('#usernameError'), false);
  setLoginFieldError($('#staffPin'), $('#staffPinError'), false);
}

function readAuthThemePreference() {
  try {
    return resolveAuthTheme(window.localStorage.getItem(AUTH_THEME_PREFERENCE_KEY));
  } catch (error) {
    console.warn('Unable to read the saved cashier login theme preference.', error);
    return 'dark';
  }
}

function setAuthTheme(preference, persist = true) {
  const theme = resolveAuthTheme(preference);
  const toggle = $('#themeToggleButton');
  $('#authView').dataset.theme = theme;
  toggle.setAttribute('aria-checked', String(theme === 'dark'));
  toggle.setAttribute('aria-label', `Switch to ${theme === 'dark' ? 'light' : 'dark'} mode`);
  if (!persist) return;
  try {
    window.localStorage.setItem(AUTH_THEME_PREFERENCE_KEY, theme);
  } catch (error) {
    console.warn('Unable to save the cashier login theme preference.', error);
  }
}

function updateAuthSystemClock() {
  $('#authSystemClock').textContent = formatAuthClock();
}

function renderBackendConnectionStatus(verified) {
  const indicatorClass = verified === true
    ? 'is-online'
    : verified === false
      ? 'is-unavailable'
      : 'is-checking';
  ['#stationConnectivityIndicator', '#footerConnectivityIndicator'].forEach((selector) => {
    const indicator = $(selector);
    indicator.classList.remove('is-online', 'is-unavailable', 'is-checking');
    indicator.classList.add(indicatorClass);
  });
  $('#backendStatusText').textContent = verified === true
    ? 'System Online'
    : verified === false
      ? 'Backend unavailable'
      : 'Checking backend connection…';
}

async function refreshAuthConnectivityStatus() {
  if ($('#authView').hidden || authConnectivityCheckInProgress) return;
  authConnectivityCheckInProgress = true;
  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), 4000);
  try {
    const response = await fetch(`${CASHIER_API_BASE_URL}/api/health`, {
      method: 'GET',
      credentials: 'omit',
      cache: 'no-store',
      signal: controller.signal,
    });
    const payload = response.ok ? await response.json() : null;
    if (!$('#authView').hidden) renderBackendConnectionStatus(isVerifiedBackendHealth(response, payload));
  } catch {
    if (!$('#authView').hidden) renderBackendConnectionStatus(false);
  } finally {
    window.clearTimeout(timeout);
    authConnectivityCheckInProgress = false;
  }
}

function startAuthConnectivityChecks() {
  if (authConnectivityRefreshInterval !== null) return;
  renderBackendConnectionStatus(null);
  void refreshAuthConnectivityStatus();
  authConnectivityRefreshInterval = window.setInterval(() => {
    void refreshAuthConnectivityStatus();
  }, 30_000);
}

function stopAuthConnectivityChecks() {
  if (authConnectivityRefreshInterval === null) return;
  window.clearInterval(authConnectivityRefreshInterval);
  authConnectivityRefreshInterval = null;
}

function setLoginSubmissionState(isSubmitting) {
  loginInProgress = isSubmitting;
  $('#loginSubmitButton').disabled = isSubmitting;
  $('#loginSubmitButton').classList.toggle('is-loading', isSubmitting);
  $('#loginSubmitButton').setAttribute('aria-busy', String(isSubmitting));
  $('#loginSubmitLabel').textContent = isSubmitting ? 'Signing in…' : 'Staff Login';
  $('#staffUsername').disabled = isSubmitting;
  $('#staffPin').disabled = isSubmitting;
  $('#togglePasswordButton').disabled = isSubmitting;
  $('#backToWelcomeButton').disabled = isSubmitting;
}

export function formatLoginError(error) {
  if (error.status === 429 && Number.isInteger(error.retryAfter) && error.retryAfter >= 0) {
    if (error.retryAfter === 0) {
      return 'Too many login attempts. Please try again now.';
    }
    const unit = error.retryAfter === 1 ? 'second' : 'seconds';
    return `Too many login attempts. Please try again in ${error.retryAfter} ${unit}.`;
  }
  if (error.status === 401) return 'Invalid username or password.';
  return error.message || 'Unable to sign in. Please try again.';
}

async function login(event) {
  event.preventDefault();
  if (loginInProgress) return;
  clearLoginErrors();

  const username = $('#staffUsername').value.trim();
  const password = $('#staffPin').value;
  const missingUsername = !username;
  const missingPassword = !password;
  setLoginFieldError($('#staffUsername'), $('#usernameError'), missingUsername);
  setLoginFieldError($('#staffPin'), $('#staffPinError'), missingPassword);
  if (missingUsername || missingPassword) {
    (missingUsername ? $('#staffUsername') : $('#staffPin')).focus();
    return;
  }

  setLoginSubmissionState(true);
  try {
    currentStaff = await orderService.login(username, password);
    pendingCollectionOrderNumber = null;
    showReadyCollectionMessage('', '');
    $('#staffPin').value = '';
    updateNavigationAccess();
    setActiveView('order-lookup', { focus: false });
    syncOrderCreationControls();
    renderCurrentStaff(currentStaff);
    showEmptyOrderDetails();
    $('#dashboardView').hidden = false;
    $('#authView').hidden = true;
    stopAuthConnectivityChecks();
    await updateDashboard();
    if (canManageStaff(currentStaff)) await loadStaffList();
  } catch (error) {
    currentStaff = null;
    updateNavigationAccess();
    setActiveView('order-lookup', { focus: false });
    $('#staffRows').replaceChildren();
    $('#staffCreateForm').reset();
    $('#dashboardView').hidden = true;
    $('#authView').hidden = false;
    $('#loginScreen').hidden = false;
    $('#loginError').textContent = formatLoginError(error);
    $('#loginError').hidden = false;
    startAuthConnectivityChecks();
  } finally {
    setLoginSubmissionState(false);
  }
}

async function logout() {
  if (collectionAction.requestInProgress) {
    showReadyCollectionMessage('Wait for the collection request to finish before signing out.', 'error');
    return;
  }
  if (orderCreationInProgress || orderCreationAttempt?.outcomeUnknown) {
    showNewOrderMessage('Resolve the order creation request before signing out.');
    return;
  }
  if (paymentAttempt.requestInFlight || paymentAttempt.outcomeUnknown) {
    $('#paymentConfirmError').textContent =
      'Resolve the current payment attempt before signing out.';
    return;
  }
  orderSearchResolutionRequestId += 1;
  orderLookupRequestId += 1;
  orderLookupInProgress = false;
  try {
    await orderService.logout();
  } catch (error) {
    showLookupMessage(error.message || 'Unable to sign out. Please try again.');
    return;
  }
  closePaymentRecord({ restoreFocus: false });
  currentStaff = null;
  settledTodayKpi.stop();
  selectedOrderNumber = null;
  selectedOrder = null;
  currentOrders = [];
  orderCreationAttempt = null;
  orderCreationInProgress = false;
  cartItems = [];
  paymentAttempt.dismiss();
  if (lookupMessageTimer) window.clearTimeout(lookupMessageTimer);
  lookupMessageTimer = null;
  if (historySyncToastTimer !== null) window.clearTimeout(historySyncToastTimer);
  historySyncToastTimer = null;
  $('#historySyncToast').hidden = true;

  $('#paymentConfirmDialog').hidden = true;
  closeCollectionConfirmation();
  showReadyCollectionMessage('', '');
  $('#receiptDialog').hidden = true;
  closeNewOrderPanel({ force: true });
  $('#orderRefreshRetry').hidden = true;
  $('#receiptRefreshNotice').hidden = true;
  $('#orderSearchInput').value = '';
  $('#historySearchInput').value = '';
  $('#historyOrderTypeFilter').value = 'ALL';
  historyPaymentStatusFilter = 'ALL';
  updateHistoryStatusButtons();
  setActiveView('order-lookup', { focus: false });
  updateNavigationAccess();
  renderHistory(currentOrders);
  $('#newOrderForm').reset();
  showNewOrderMessage('');
  renderCart();
  $('#lookupMessage').textContent = '';
  $('#lookupMessage').className = 'inline-message';
  resetPaymentForm();
  showEmptyOrderDetails();
  setText('#currentStaffName', '');
  setText('#currentStaffRole', '');
  setText('#cashierInitials', '');
  $('#adminHeaderIdentity').hidden = true;
  $('#cashierHeaderIdentity').hidden = true;
  showWelcomeScreen();
}

function attachEvents() {
  $('#staffLoginButton').addEventListener('click', showLoginScreen);
  $('#backToWelcomeButton').addEventListener('click', showWelcomeScreen);
  $('#themeToggleButton').addEventListener('click', () => {
    const currentTheme = $('#authView').dataset.theme;
    setAuthTheme(currentTheme === 'dark' ? 'light' : 'dark');
  });
  $('#staffLoginForm').addEventListener('submit', login);
  $('#logoutButton').addEventListener('click', () => void logout());
  $('#mobileNavigationToggle').addEventListener('click', () => {
    const sidebar = $('#posSidebar');
    const isOpen = sidebar.classList.toggle('is-open');
    $('#mobileNavigationToggle').setAttribute('aria-expanded', String(isOpen));
    $('#sidebarScrim').hidden = !isOpen;
    if (isOpen) {
      sidebar.querySelector('[data-view-target]:not([hidden])')?.focus();
    }
  });
  $('#sidebarScrim').addEventListener('click', () => {
    closeMobileNavigation();
    $('#mobileNavigationToggle').focus();
  });
  document.querySelectorAll('[data-view-target]').forEach((button) => {
    button.addEventListener('click', () => {
      if (button.dataset.viewTarget === 'new-order') {
        void openNewOrderPanel();
      } else {
        setActiveView(button.dataset.viewTarget);
      }
    });
  });
  document.querySelectorAll('[data-focus-view]').forEach((button) => {
    button.addEventListener('click', () => {
      setActiveView(button.dataset.focusView, { focusId: button.dataset.focusTarget });
    });
  });
  $('#retryProductLoadButton').addEventListener('click', () => void loadProductCatalog());
  $('#clearCartButton').addEventListener('click', clearCart);
  $('#newOrderForm').addEventListener('submit', (event) => void createCashierOrder(event));
  $('#newOrderForm').addEventListener('change', () => syncOrderCreationControls());
  $('#refreshStaffButton').addEventListener('click', () => void loadStaffList());
  $('#retryOrderRefreshButton').addEventListener('click', (event) => {
    void retryOrderRefresh(event.currentTarget);
  });
  $('#receiptRetryOrderRefreshButton').addEventListener('click', (event) => {
    void retryOrderRefresh(event.currentTarget, {
      refreshErrorMessage: PAYMENT_REFRESH_ERROR_MESSAGE,
      showReceiptRefreshNotice: true,
    });
  });
  $('#staffCreateForm').addEventListener('submit', (event) => void createStaff(event));
  $('#newStaffPassword').addEventListener('input', (event) => {
    clearStaffPasswordValidity(event.currentTarget);
  });
  $('#togglePasswordButton').addEventListener('click', () => {
    const password = $('#staffPin');
    const isVisible = password.type === 'text';
    password.type = isVisible ? 'password' : 'text';
    $('#togglePasswordButton').textContent = isVisible ? 'Show' : 'Hide';
    $('#togglePasswordButton').setAttribute('aria-label', `${isVisible ? 'Show' : 'Hide'} password`);
    $('#togglePasswordButton').setAttribute('aria-pressed', String(!isVisible));
  });
  $('#staffUsername').addEventListener('input', () => {
    if ($('#staffUsername').value.trim()) setLoginFieldError($('#staffUsername'), $('#usernameError'), false);
    $('#loginError').hidden = true;
  });
  $('#staffPin').addEventListener('input', () => {
    if ($('#staffPin').value) setLoginFieldError($('#staffPin'), $('#staffPinError'), false);
    $('#loginError').hidden = true;
  });
  $('#orderSearchForm').addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!currentStaff) return;
    await findOrderFromInput($('#orderSearchInput').value);
  });
  $('#orderSearchInput').addEventListener('input', () => {
    $('#lookupCandidates').hidden = true;
  });
  $('#pendingQueueFilters').addEventListener('click', (event) => {
    const button = event.target.closest('[data-pending-filter]');
    if (!button) return;
    pendingQueueTypeFilter = button.dataset.pendingFilter;
    renderPendingQueue();
  });
  $('#refreshReadyCollectionButton').addEventListener('click', (event) => {
    void refreshReadyCollection(event.currentTarget);
  });
  $('#cancelCollectionButton').addEventListener('click', closeCollectionConfirmation);
  $('#confirmCollectionButton').addEventListener('click', () => void confirmCollection());
  $('#collectionConfirmDialog').addEventListener('click', (event) => {
    if (event.target === event.currentTarget) closeCollectionConfirmation();
  });
  $('#historySearchInput').addEventListener('input', () => {
    renderHistory(currentOrders);
  });
  $('#historySearchForm').addEventListener('submit', (event) => {
    event.preventDefault();
    renderHistory(currentOrders);
  });
  $('#historyStatusFilters').addEventListener('click', (event) => {
    const button = event.target.closest('[data-history-status]');
    if (!button) return;
    historyPaymentStatusFilter = button.dataset.historyStatus;
    updateHistoryStatusButtons();
    renderHistory(currentOrders);
  });
  $('#historyOrderTypeFilter').addEventListener('change', () => {
    renderHistory(currentOrders);
  });
  $('#refreshHistoryButton').addEventListener('click', (event) => {
    void refreshOrderHistory(event.currentTarget);
  });
  $('#paymentRecordIconCloseButton').addEventListener('click', () => closePaymentRecord());
  $('#paymentRecordCloseButton').addEventListener('click', () => closePaymentRecord());
  $('#paymentRecordDialog').addEventListener('click', (event) => {
    if (event.target === event.currentTarget) closePaymentRecord();
  });
  $('#paymentForm').addEventListener('change', (event) => {
    if (event.target.name === 'paymentMethod') {
      const method = selectedMethod();
      $('#cashFields').hidden = method !== 'CASH';
      $('#gcashFields').hidden = method !== 'GCASH';
    }
    refreshPaymentReadiness();
  });
  $('#cashReceived').addEventListener('input', refreshPaymentReadiness);
  $('#gcashReference').addEventListener('input', refreshPaymentReadiness);
  $('#gcashManuallyVerified').addEventListener('change', refreshPaymentReadiness);
  $('#paymentForm').addEventListener('submit', openPaymentConfirmation);
  $('#confirmPaymentButton').addEventListener('click', confirmPayment);
  $('#receiptCloseButton').addEventListener('click', closePaymentReceipt);
  $('#receiptPrintButton').addEventListener('click', () => window.print());
  bindPaymentConfirmationDismissHandlers({
    cancelButton: $('#cancelPaymentButton'),
    backdrop: $('#paymentConfirmDialog'),
    documentObject: document,
  }, closePaymentConfirmation);
  document.addEventListener('keydown', (event) => {
    if (!$('#paymentRecordDialog').hidden && trapPaymentRecordFocus(event)) return;
    if (shouldTriggerCreateOrderShortcut({
      key: event.key,
      repeat: event.repeat,
      newOrderActive: currentView === 'new-order',
      createButtonDisabled: $('#createCashierOrderButton').disabled,
      target: event.target,
      activeElement: document.activeElement,
    })) {
      event.preventDefault();
      $('#newOrderForm').requestSubmit($('#createCashierOrderButton'));
    }
    if (event.key === 'Escape' && $('#posSidebar').classList.contains('is-open')) {
      closeMobileNavigation();
      $('#mobileNavigationToggle').focus();
    }
    if (event.key === 'Escape' && !$('#receiptDialog').hidden) closePaymentReceipt();
    if (event.key === 'Escape' && !$('#collectionConfirmDialog').hidden) {
      closeCollectionConfirmation();
    }
  });
}

async function init() {
  setAuthTheme(readAuthThemePreference(), false);
  updateAuthSystemClock();
  window.setInterval(updateAuthSystemClock, 1000);
  updateHeaderClock();
  window.setInterval(updateHeaderClock, 1000);
  attachEvents();
  showEmptyOrderDetails();
  showWelcomeScreen();
  try {
    const staff = await orderService.getCurrentStaff();
    if (!staff) return;
    currentStaff = staff;
    updateNavigationAccess();
    setActiveView('order-lookup', { focus: false });
    syncOrderCreationControls();
    renderCurrentStaff(currentStaff);
    $('#dashboardView').hidden = false;
    $('#authView').hidden = true;
    stopAuthConnectivityChecks();
    await updateDashboard();
    if (canManageStaff(currentStaff)) await loadStaffList();
  } catch (error) {
    $('#loginError').textContent = error.message || 'Unable to verify the staff session.';
    $('#loginError').hidden = false;
    showLoginScreen();
  }
}

if (typeof document !== 'undefined') {
  init().catch((error) => {
    console.error('Cashier POS initialization failed:', error);
    $('#loginError').textContent = 'Unable to initialize staff sign-in. Please reload the POS.';
    $('#loginError').hidden = false;
  });
}
