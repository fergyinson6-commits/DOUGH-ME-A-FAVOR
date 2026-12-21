const API_BASE_URL = (window.DMF_API_BASE_URL || 'http://127.0.0.1:3000').replace(/\/+$/, '');
const API_ROOT = `${API_BASE_URL}/api`;
let csrfToken = null;

function requestError(response, result) {
  const error = new Error(
    typeof result?.message === 'string'
      ? result.message
      : 'The order service returned an invalid response.',
  );
  error.status = response.status;
  error.contentType = response.headers?.get('content-type') || '';
  error.responseKind = 'json';
  const retryAfter = response.headers?.get('retry-after');
  if (typeof retryAfter === 'string' && retryAfter.trim()) {
    const seconds = Number(retryAfter);
    if (/^\d+(?:\.\d+)?$/.test(retryAfter.trim()) && Number.isFinite(seconds)) {
      error.retryAfter = Math.max(0, Math.ceil(seconds));
    } else {
      const retryAt = Date.parse(retryAfter);
      if (!Number.isNaN(retryAt)) {
        error.retryAfter = Math.max(0, Math.ceil((retryAt - Date.now()) / 1000));
      }
    }
  }
  if (typeof result?.code === 'string') error.code = result.code;
  return error;
}

function responseError(response, responseKind, message) {
  const error = new Error(message);
  error.status = response.status;
  error.contentType = response.headers?.get('content-type') || '';
  error.responseKind = responseKind;
  return error;
}

function isJsonContentType(contentType) {
  return /^application\/(?:[\w.+-]+\+)?json(?:\s*;|$)/i.test(contentType.trim());
}

function normalizeStaff(staff) {
  if (
    !staff
    || !Number.isSafeInteger(staff.id)
    || typeof staff.username !== 'string'
    || typeof staff.display_name !== 'string'
    || !['ADMIN', 'CASHIER', 'KITCHEN'].includes(staff.role)
    || typeof staff.is_active !== 'boolean'
  ) {
    throw new Error('The staff service returned an account with an invalid format.');
  }
  return {
    id: staff.id,
    username: staff.username,
    display_name: staff.display_name,
    role: staff.role,
    is_active: staff.is_active,
  };
}

export function canManageStaff(staff) {
  return staff?.role === 'ADMIN';
}

export function formatSignedInStaff(staff) {
  return `${staff.display_name} · ${staff.role}`;
}

export function canChangeStaffAccess(actor, target) {
  return canManageStaff(actor)
    && Number.isSafeInteger(actor.id)
    && Number.isSafeInteger(target?.id)
    && actor.id !== target.id;
}

export function validateStaffPasswordInput(input) {
  const passwordLength = new TextEncoder().encode(input.value).length;
  const valid = passwordLength >= 12 && passwordLength <= 72;
  input.setCustomValidity(valid ? '' : 'Password must be 12–72 UTF-8 bytes.');
  return valid;
}

export function clearStaffPasswordValidity(input) {
  input.setCustomValidity('');
}

async function readResponse(response) {
  const contentType = response.headers?.get('content-type') || '';
  let text;
  try {
    text = await response.text();
  } catch {
    throw responseError(
      response,
      'body-read-failed',
      'The order service response could not be read.',
    );
  }
  if (!text.trim()) {
    throw responseError(response, 'empty', 'The order service returned an empty response.');
  }
  if (!isJsonContentType(contentType)) {
    throw responseError(response, 'non-json', 'The order service returned a non-JSON response.');
  }
  try {
    return JSON.parse(text);
  } catch {
    throw responseError(
      response,
      'malformed-json',
      'The order service returned malformed JSON.',
    );
  }
}

function paymentOutcomeUnknown(error, responseKind = 'invalid-payment-response') {
  const details = [];
  if (Number.isInteger(error.status)) details.push(`HTTP ${error.status}`);
  if (error.contentType) details.push(`Content-Type ${error.contentType}`);
  const suffix = details.length > 0 ? ` (${details.join(', ')})` : '';
  const messages = {
    network: 'The connection ended before the payment result could be confirmed.',
    empty: 'The payment service returned an empty response.',
    'body-read-failed': 'The payment service response could not be read.',
    'malformed-json': 'The payment service returned malformed JSON.',
    'non-json': 'The payment service returned a non-JSON response.',
    'unexpected-status': 'The payment service returned an unexpected success status.',
    'invalid-payment-response': 'The payment response did not confirm a committed PAID payment.',
    json: 'The payment service returned an error, but its outcome could not be confirmed.',
  };
  const result = new Error(
    `Payment outcome is unknown. ${messages[responseKind] || messages['invalid-payment-response']}${suffix}`,
  );
  result.status = error.status;
  result.contentType = error.contentType || '';
  result.responseKind = responseKind;
  result.outcomeUnknown = true;
  return result;
}

async function authenticatedFetch(url, options = {}, { successStatuses } = {}) {
  let response;
  try {
    response = await fetch(url, {
      ...options,
      credentials: 'include',
      headers: {
        ...(options.headers || {}),
        ...(csrfToken && options.method && options.method !== 'GET'
          ? { 'X-CSRF-Token': csrfToken }
          : {}),
      },
    });
  } catch {
    const error = new Error('Cannot reach the order service. Check the backend connection, then retry.');
    error.responseKind = 'network';
    throw error;
  }
  if (response.status === 401) csrfToken = null;
  const result = await readResponse(response);
  const unexpectedSuccessStatus = response.ok
    && successStatuses
    && !successStatuses.includes(response.status);
  if (!response.ok || result?.status !== 'success' || unexpectedSuccessStatus) {
    const error = requestError(response, result);
    if (response.status >= 500 || response.ok) error.outcomeUnknown = true;
    if (unexpectedSuccessStatus) error.responseKind = 'unexpected-status';
    throw error;
  }
  return result;
}

function normalizeOrder(order) {
  if (
    !order
    || typeof order.order_number !== 'string'
    || typeof order.created_at !== 'string'
    || Number.isNaN(Date.parse(order.created_at))
    || !Array.isArray(order.items)
  ) {
    throw new Error('The orders API returned an order with an invalid format.');
  }

  const subtotal = Number(order.subtotal);
  const total = Number(order.total ?? order.total_amount);
  if (!Number.isFinite(subtotal) || !Number.isFinite(total)) {
    throw new Error(`The orders API returned invalid totals for ${order.order_number}.`);
  }

  return {
    ...order,
    subtotal,
    total,
    items: order.items.map((item) => {
      const unitPrice = Number(item.unitPrice ?? item.unit_price);
      const itemSubtotal = Number(item.subtotal);
      if (!Number.isFinite(unitPrice) || !Number.isFinite(itemSubtotal)) {
        throw new Error(`The orders API returned invalid item amounts for ${order.order_number}.`);
      }
      return { ...item, unitPrice, subtotal: itemSubtotal };
    }),
  };
}

function normalizeProduct(product) {
  const price = String(product?.price ?? '');
  if (
    !product
    || !Number.isSafeInteger(product.id)
    || product.id <= 0
    || typeof product.name !== 'string'
    || !product.name.trim()
    || typeof product.category !== 'string'
    || !product.category.trim()
    || !/^\d+(?:\.\d{1,2})?$/.test(price)
    || (product.image_url !== null && typeof product.image_url !== 'string')
    || typeof product.is_available !== 'boolean'
  ) {
    throw new Error('The products API returned a product with an invalid format.');
  }
  return { ...product, price };
}

export class OrderService {
  async login(username, password) {
    const result = await authenticatedFetch(`${API_ROOT}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password }),
    });
    if (typeof result.csrfToken !== 'string' || !result.staff) {
      throw new Error('The authentication service returned an invalid response.');
    }
    csrfToken = result.csrfToken;
    return result.staff;
  }

  async getCurrentStaff() {
    let response;
    try {
      response = await fetch(`${API_ROOT}/auth/me`, { credentials: 'include' });
    } catch {
      throw new Error('Cannot reach the authentication service.');
    }
    if (response.status === 401) {
      csrfToken = null;
      return null;
    }
    const result = await readResponse(response);
    if (!response.ok || result?.status !== 'success' || !result.staff) {
      throw requestError(response, result);
    }
    if (typeof result.csrfToken !== 'string') {
      throw new Error('The authentication service returned an invalid session.');
    }
    csrfToken = result.csrfToken;
    return result.staff;
  }

  async logout() {
    try {
      if (!csrfToken && !await this.getCurrentStaff()) return;
      await authenticatedFetch(`${API_ROOT}/auth/logout`, { method: 'POST' });
    } catch (error) {
      if (error.status !== 401) throw error;
    } finally {
      csrfToken = null;
    }
  }

  async getOrders() {
    const result = await authenticatedFetch(`${API_ROOT}/orders`);
    if (!Array.isArray(result.orders)) {
      throw new Error('The order service returned an invalid orders response.');
    }
    return result.orders.map(normalizeOrder);
  }

  async markOrderCollected(orderNumber) {
    const key = typeof orderNumber === 'string'
      ? orderNumber.trim().toLocaleUpperCase()
      : '';
    if (!key || key.length > 30) {
      throw new Error('Provide a valid internal order number for collection.');
    }

    const result = await authenticatedFetch(
      `${API_ROOT}/cashier/orders/${encodeURIComponent(key)}/collection`,
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ cashier_confirms_handed_to_customer: true }),
      },
      { successStatuses: [200] },
    );
    const displayOrderNumber = result.order?.display_order_number;
    const validDisplayOrderNumber = displayOrderNumber === null
      || (typeof displayOrderNumber === 'string' && /^\d{3,}$/.test(displayOrderNumber));
    if (
      !result.order
      || result.order.order_status !== 'COLLECTED'
      || !validDisplayOrderNumber
      || typeof result.order.collected_at !== 'string'
      || Number.isNaN(Date.parse(result.order.collected_at))
    ) {
      throw new Error('The collection service returned an invalid confirmation.');
    }
    return result.order;
  }

  async getCashierMetrics() {
    const result = await authenticatedFetch(`${API_ROOT}/cashier/metrics`);
    if (
      typeof result.settled_today !== 'string'
      || !/^\d+\.\d{2}$/.test(result.settled_today)
      || typeof result.business_date !== 'string'
      || !/^\d{4}-\d{2}-\d{2}$/.test(result.business_date)
      || typeof result.next_refresh_at !== 'string'
      || !Number.isFinite(Date.parse(result.next_refresh_at))
    ) {
      throw new Error('The cashier metrics API returned an invalid metrics response.');
    }
    return {
      settled_today: result.settled_today,
      business_date: result.business_date,
      next_refresh_at: result.next_refresh_at,
    };
  }

  async getProducts() {
    const result = await authenticatedFetch(`${API_ROOT}/products`);
    if (!Array.isArray(result.products)) {
      throw new Error('The products API returned an invalid products response.');
    }
    return result.products.map(normalizeProduct);
  }

  async createCashierOrder(order, idempotencyKey) {
    const keyPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
    if (
      !order
      || !['DINE_IN', 'TAKE_OUT'].includes(order.order_type)
      || !['CASH', 'GCASH'].includes(order.payment_method)
      || !Array.isArray(order.items)
      || order.items.length === 0
      || typeof idempotencyKey !== 'string'
      || !keyPattern.test(idempotencyKey)
    ) {
      throw new Error('Provide a valid cashier order and idempotency key.');
    }

    const items = order.items.map((item) => {
      if (
        !item
        || !Number.isSafeInteger(item.product_id)
        || item.product_id <= 0
        || !Number.isSafeInteger(item.quantity)
        || item.quantity <= 0
        || (item.selected_pizza_ids !== undefined
          && (!Array.isArray(item.selected_pizza_ids)
            || item.selected_pizza_ids.length !== 2
            || item.selected_pizza_ids.some((id) => !Number.isSafeInteger(id) || id <= 0)))
      ) {
        throw new Error('Provide valid products, quantities, and combo selections.');
      }
      return {
        product_id: item.product_id,
        quantity: item.quantity,
        ...(item.selected_pizza_ids
          ? { selected_pizza_ids: [...item.selected_pizza_ids] }
          : {}),
      };
    });
    const requestBody = {
      order_type: order.order_type,
      payment_method: order.payment_method,
      items,
    };

    let result;
    try {
      result = await authenticatedFetch(
        `${API_ROOT}/cashier/orders`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Idempotency-Key': idempotencyKey,
          },
          body: JSON.stringify(requestBody),
        },
        { successStatuses: [200, 201] },
      );
    } catch (error) {
      const definiteClientError =
        Number.isInteger(error.status)
        && error.status >= 400
        && error.status < 500
        && error.responseKind === 'json'
        && !error.outcomeUnknown;
      if (!definiteClientError) error.outcomeUnknown = true;
      throw error;
    }

    try {
      if (!result.order) {
        throw new Error('The order service returned an invalid cashier order response.');
      }
      return normalizeOrder(result.order);
    } catch (error) {
      error.outcomeUnknown = true;
      throw error;
    }
  }

  async getStaff() {
    const result = await authenticatedFetch(`${API_ROOT}/admin/staff`);
    if (!Array.isArray(result.staff)) {
      throw new Error('The staff service returned an invalid staff list.');
    }
    return result.staff.map(normalizeStaff);
  }

  async createStaff({ username, display_name, password, role }) {
    if (typeof username !== 'string' || !/^[a-z0-9._-]{3,64}$/i.test(username.trim())) {
      throw new Error('Username must be 3–64 characters and use only letters, numbers, dots, underscores, or hyphens.');
    }
    if (typeof display_name !== 'string' || !display_name.trim() || display_name.trim().length > 100) {
      throw new Error('Display name is required and must be 100 characters or fewer.');
    }
    if (typeof password !== 'string') {
      throw new Error('Password is required.');
    }
    const passwordBytes = new TextEncoder().encode(password).length;
    if (passwordBytes < 12 || passwordBytes > 72) {
      throw new Error('Password must be 12–72 bytes long.');
    }
    if (!['CASHIER', 'KITCHEN'].includes(role)) {
      throw new Error('Choose either Cashier or Kitchen Staff as the role.');
    }
    const result = await authenticatedFetch(`${API_ROOT}/admin/staff`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, display_name, password, role }),
    });
    if (!result.staff) throw new Error('The staff service returned an invalid account response.');
    return normalizeStaff(result.staff);
  }

  async updateStaff(staffId, updates) {
    if (!Number.isSafeInteger(staffId) || staffId <= 0 || !updates || typeof updates !== 'object') {
      throw new Error('Provide a valid staff account and changes.');
    }
    const allowedKeys = ['display_name', 'role', 'is_active'];
    const keys = Object.keys(updates);
    if (
      keys.length === 0
      || keys.some((key) => !allowedKeys.includes(key))
      || (updates.display_name !== undefined
        && (typeof updates.display_name !== 'string'
          || !updates.display_name.trim()
          || updates.display_name.trim().length > 100))
      || (updates.role !== undefined && !['CASHIER', 'KITCHEN'].includes(updates.role))
      || (updates.is_active !== undefined && typeof updates.is_active !== 'boolean')
    ) {
      throw new Error('Provide valid staff account changes.');
    }
    const result = await authenticatedFetch(`${API_ROOT}/admin/staff/${staffId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(updates),
    });
    if (!result.staff) throw new Error('The staff service returned an invalid account response.');
    return normalizeStaff(result.staff);
  }

  async findOrder(orderNumber) {
    const key = String(orderNumber || '').trim().toLocaleUpperCase();
    if (!key) return null;

    let response;
    try {
      response = await fetch(`${API_ROOT}/orders/${encodeURIComponent(key)}`, {
        credentials: 'include',
      });
    } catch {
      throw new Error('Cannot reach the order service. Check the backend connection, then retry.');
    }

    if (response.status === 404) return null;
    const result = await readResponse(response);
    if (!response.ok || result?.status !== 'success' || !result.order) {
      throw requestError(response, result);
    }

    const order = normalizeOrder(result.order);
    if (order.order_number.toLocaleUpperCase() !== key) {
      throw new Error('The order service returned a different order than requested.');
    }
    return order;
  }

  async getAdminPaymentRecord(orderNumber) {
    const key = String(orderNumber || '').trim().toLocaleUpperCase();
    if (!key) return null;

    const result = await authenticatedFetch(
      `${API_ROOT}/admin/payment-records/${encodeURIComponent(key)}`,
    );
    if (!result.order) {
      throw new Error('The payment records service returned an invalid order response.');
    }

    const order = normalizeOrder(result.order);
    if (
      order.order_number.toLocaleUpperCase() !== key
      || !Array.isArray(order.payment_history)
    ) {
      throw new Error('The payment records service returned an invalid payment history.');
    }
    return order;
  }

  async recordPayment(orderNumber, payment) {
    const keyPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
    if (
      typeof orderNumber !== 'string'
      || !orderNumber.trim()
      || !payment
      || typeof payment !== 'object'
      || typeof payment.idempotencyKey !== 'string'
      || !keyPattern.test(payment.idempotencyKey)
    ) {
      throw new Error('Provide a valid order and payment idempotency key.');
    }

    let body;
    if (payment.method === 'CASH') {
      if (typeof payment.amountReceived !== 'string') {
        throw new Error('Enter the cash amount received.');
      }
      body = {
        payment_method: 'CASH',
        amount_received: payment.amountReceived,
      };
    } else if (payment.method === 'GCASH') {
      if (
        typeof payment.referenceNumber !== 'string'
        || !payment.referenceNumber.trim()
        || payment.gcashManuallyVerified !== true
      ) {
        throw new Error('Verify GCash receipt and enter its reference number.');
      }
      body = {
        payment_method: 'GCASH',
        reference_number: payment.referenceNumber.trim(),
        gcash_manually_verified: true,
      };
    } else {
      throw new Error('Payment method must be CASH or GCASH.');
    }

    let result;
    try {
      result = await authenticatedFetch(
        `${API_ROOT}/orders/${encodeURIComponent(orderNumber.trim().toLocaleUpperCase())}/payments`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Idempotency-Key': payment.idempotencyKey,
          },
          body: JSON.stringify(body),
        },
        { successStatuses: [200, 201] },
      );
    } catch (error) {
      if (
        Number.isInteger(error.status)
        && error.status >= 400
        && error.status < 500
        && error.responseKind === 'json'
        && !error.outcomeUnknown
      ) {
        throw error;
      }
      throw paymentOutcomeUnknown(error, error.responseKind || 'network');
    }

    try {
      if (!result.order || !result.payment) {
        throw new Error('The payment service returned an invalid response.');
      }
      const order = normalizeOrder(result.order);
      const recordedPayment = result.payment;
      if (
        order.order_number.toLocaleUpperCase()
          !== orderNumber.trim().toLocaleUpperCase()
        || !Number.isSafeInteger(order.id)
        || recordedPayment.order_id !== order.id
        || order.payment_method !== payment.method
        || order.payment_status !== 'PAID'
        || recordedPayment.payment_status !== 'PAID'
        || recordedPayment.payment_method !== payment.method
        || !Number.isSafeInteger(recordedPayment.id)
        || typeof recordedPayment.paid_at !== 'string'
        || Number.isNaN(Date.parse(recordedPayment.paid_at))
      ) {
        throw new Error('The payment service returned an unconfirmed payment.');
      }
      return { order, payment: recordedPayment };
    } catch (error) {
      throw paymentOutcomeUnknown(error, 'invalid-payment-response');
    }
  }
}

export const orderService = new OrderService();
