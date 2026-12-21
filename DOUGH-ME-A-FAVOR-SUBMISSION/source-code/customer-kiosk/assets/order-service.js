const API_BASE_URL = (window.DMF_API_BASE_URL || 'http://localhost:3000').replace(/\/+$/, '');
const ORDER_API_URL = `${API_BASE_URL}/api/orders`;
const ATTEMPT_STORAGE_KEY = 'dmf_pending_order_attempt';
const SESSION_STORAGE_KEY = 'dmf_order_session';
const TAB_ID_STORAGE_KEY = 'dmf_order_tab_id';
const ORDER_LOCK_NAME = 'dmf-order-submission';
const IDEMPOTENCY_KEY_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const REQUEST_TIMEOUT_MS = 20000;

export class OrderSubmissionError extends Error {
  constructor(message, outcome, code = 'ORDER_SUBMISSION_FAILED') {
    super(message);
    this.name = 'OrderSubmissionError';
    this.outcome = outcome;
    this.code = code;
  }
}

export class OrderService {
  constructor() {
    this.listeners = new Set();
    window.addEventListener('storage', (event) => {
      if (event.key === ATTEMPT_STORAGE_KEY || event.key === SESSION_STORAGE_KEY) {
        this.notifyListeners({ type: event.key === SESSION_STORAGE_KEY ? 'session' : 'attempt' });
      }
    });
  }

  subscribe(listener) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  notifyListeners(change) {
    this.listeners.forEach((listener) => listener(change));
  }

  verifyCrossTabCoordination() {
    try {
      if (typeof navigator.locks?.request !== 'function') {
        throw new Error('This browser does not support cross-tab order locking.');
      }
      if (typeof window.addEventListener !== 'function') {
        throw new Error('This browser cannot synchronize order state between tabs.');
      }

      const probeKey = `dmf_coordination_probe_${this.createIdempotencyKey()}`;
      localStorage.setItem(probeKey, 'ok');
      if (localStorage.getItem(probeKey) !== 'ok') {
        throw new Error('Shared browser storage could not be verified.');
      }
      localStorage.removeItem(probeKey);
      this.getTabId();
      return true;
    } catch (error) {
      if (error instanceof OrderSubmissionError) throw error;
      throw new OrderSubmissionError(
        `${error.message || 'Cross-tab order coordination is unavailable.'} Order submission is blocked for safety.`,
        'storage',
        'CROSS_TAB_COORDINATION_UNAVAILABLE',
      );
    }
  }

  getTabId() {
    let tabId;
    try {
      tabId = sessionStorage.getItem(TAB_ID_STORAGE_KEY);
      if (!tabId) {
        tabId = this.createIdempotencyKey();
        sessionStorage.setItem(TAB_ID_STORAGE_KEY, tabId);
      }
    } catch {
      throw new OrderSubmissionError(
        'This tab cannot store its order-session identity. Order submission is blocked for safety.',
        'storage',
        'CROSS_TAB_COORDINATION_UNAVAILABLE',
      );
    }
    return tabId;
  }

  getSharedSessionId() {
    try {
      return localStorage.getItem(SESSION_STORAGE_KEY);
    } catch {
      throw new OrderSubmissionError(
        'Shared order-session state cannot be read. Order submission is blocked for safety.',
        'storage',
        'CROSS_TAB_COORDINATION_UNAVAILABLE',
      );
    }
  }

  getSharedState() {
    return {
      attempt: this.getStoredAttempt(),
      sessionId: this.getSharedSessionId(),
      tabId: this.getTabId(),
    };
  }

  async withOrderLock(callback) {
    this.verifyCrossTabCoordination();
    try {
      return await navigator.locks.request(
        ORDER_LOCK_NAME,
        { mode: 'exclusive', ifAvailable: true },
        async (lock) => {
          if (!lock) {
            throw new OrderSubmissionError(
              'An order is currently being processed in another tab. Wait for its status to update before continuing.',
              'busy',
              'ORDER_ACTIVE_IN_ANOTHER_TAB',
            );
          }
          return callback();
        },
      );
    } catch (error) {
      if (error instanceof OrderSubmissionError) throw error;
      throw new OrderSubmissionError(
        'Cross-tab order coordination failed. Order submission is blocked for safety.',
        'storage',
        'CROSS_TAB_COORDINATION_UNAVAILABLE',
      );
    }
  }

  getStoredAttempt() {
    let serialized;
    try {
      serialized = localStorage.getItem(ATTEMPT_STORAGE_KEY);
    } catch {
      throw new OrderSubmissionError(
        'Order retry protection is unavailable because browser storage cannot be read. No order was submitted.',
        'storage',
        'ORDER_STORAGE_UNAVAILABLE',
      );
    }
    if (serialized === null) return null;

    let attempt;
    try {
      attempt = JSON.parse(serialized);
    } catch {
      throw new OrderSubmissionError(
        'The saved order attempt is unreadable. Do not submit a new order; contact the cashier.',
        'conflict',
        'ORDER_ATTEMPT_UNREADABLE',
      );
    }
    if (
      !attempt
      || !IDEMPOTENCY_KEY_PATTERN.test(attempt.key)
      || typeof attempt.fingerprint !== 'string'
      || !attempt.payload
      || !['pending', 'rejected', 'conflict', 'confirmed'].includes(attempt.state)
      || (attempt.state === 'confirmed' && !attempt.order)
    ) {
      throw new OrderSubmissionError(
        'The saved order attempt is invalid. Do not submit a new order; contact the cashier.',
        'conflict',
        'ORDER_ATTEMPT_INVALID',
      );
    }
    return attempt;
  }

  clearStoredAttempt() {
    return this.startNewSession();
  }

  async createOrder(orderData) {
    const payload = this.validateOrderData(orderData);
    const fingerprint = JSON.stringify(payload);
    return this.withOrderLock(async () => {
      const attempt = this.getStoredAttempt();
      const tabId = this.getTabId();
      if (orderData.expectedSessionId !== this.getSharedSessionId()) {
        throw new OrderSubmissionError(
          'This tab belongs to an older customer session. Wait for the kiosk to synchronize before submitting.',
          'busy',
          'STALE_ORDER_SESSION',
        );
      }

      if (attempt && attempt.state !== 'rejected') {
        if (attempt.fingerprint !== fingerprint) {
          throw new OrderSubmissionError(
            'A previous order attempt is unresolved. Retry that exact order before changing or submitting another order.',
            'unknown',
            'ORDER_ATTEMPT_MISMATCH',
          );
        }
        if (attempt.state === 'confirmed') {
          if (attempt.ownerTabId !== tabId) {
            throw new OrderSubmissionError(
              'This order was completed in another tab. Start a new customer session before placing another order.',
              'busy',
              'ORDER_COMPLETED_IN_ANOTHER_TAB',
            );
          }
          return attempt.order;
        }
        if (attempt.state === 'conflict') {
          throw new OrderSubmissionError(
            'The saved Idempotency-Key conflicts with a different server request. Do not submit a new order; contact the cashier.',
            'conflict',
            'IDEMPOTENCY_KEY_CONFLICT',
          );
        }
        const ownedAttempt = this.transferPendingAttempt(attempt, tabId);
        return this.submitOrder(ownedAttempt);
      }

      let nextAttempt;
      if (attempt?.state === 'rejected' && attempt.fingerprint === fingerprint) {
        nextAttempt = { ...attempt, state: 'pending', error: null, ownerTabId: tabId };
      } else {
        nextAttempt = {
          key: this.createIdempotencyKey(),
          fingerprint,
          payload,
          state: 'pending',
          ownerTabId: tabId,
        };
      }
      this.persistAttempt(
        nextAttempt,
        'No order was submitted because retry protection could not be saved.',
      );
      this.notifyListeners({ type: 'attempt', local: true });
      return this.submitOrder(nextAttempt);
    });
  }

  async recoverPendingAttempt(expectedAttempt, expectedSessionId) {
    return this.withOrderLock(async () => {
      const attempt = this.getStoredAttempt();
      const tabId = this.getTabId();
      if (expectedSessionId !== this.getSharedSessionId()) {
        throw new OrderSubmissionError(
          'This tab belongs to an older customer session. Wait for the kiosk to synchronize before recovering.',
          'busy',
          'STALE_ORDER_SESSION',
        );
      }
      if (
        !expectedAttempt
        || expectedAttempt.state !== 'pending'
        || !attempt
        || attempt.state !== 'pending'
        || attempt.key !== expectedAttempt.key
        || attempt.fingerprint !== expectedAttempt.fingerprint
        || JSON.stringify(attempt.payload) !== JSON.stringify(expectedAttempt.payload)
        || JSON.stringify(attempt.payload) !== attempt.fingerprint
      ) {
        throw new OrderSubmissionError(
          'The saved order changed before recovery could begin. Its current status must be checked before continuing.',
          'busy',
          'ORDER_ATTEMPT_CHANGED',
        );
      }

      let validatedPayload;
      try {
        validatedPayload = this.validateOrderData(attempt.payload);
      } catch {
        throw new OrderSubmissionError(
          'The saved pending order is incomplete or invalid. It remains saved, and no order was submitted.',
          'conflict',
          'ORDER_ATTEMPT_INVALID',
        );
      }
      if (JSON.stringify(validatedPayload) !== JSON.stringify(attempt.payload)) {
        throw new OrderSubmissionError(
          'The saved pending order is incomplete or invalid. It remains saved, and no order was submitted.',
          'conflict',
          'ORDER_ATTEMPT_INVALID',
        );
      }

      const ownedAttempt = this.transferPendingAttempt(attempt, tabId);
      return this.submitOrder(ownedAttempt);
    });
  }

  transferPendingAttempt(attempt, tabId) {
    if (attempt.ownerTabId === tabId) return attempt;
    const ownedAttempt = { ...attempt, ownerTabId: tabId };
    this.persistAttempt(
      ownedAttempt,
      'The order outcome is still protected, but ownership could not be saved. Do not start another order.',
    );
    this.notifyListeners({ type: 'attempt', local: true });
    return ownedAttempt;
  }

  async submitOrder(attempt) {
    const { payload } = attempt;
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    let response;
    try {
      response = await fetch(ORDER_API_URL, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Idempotency-Key': attempt.key,
        },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
    } catch {
      throw new OrderSubmissionError(
        controller.signal.aborted
          ? 'The order request timed out. Its outcome is unknown; retry this same order safely.'
          : 'The connection was interrupted. The order outcome is unknown; retry this same order safely.',
        'unknown',
        controller.signal.aborted ? 'ORDER_REQUEST_TIMEOUT' : 'ORDER_CONNECTION_INTERRUPTED',
      );
    } finally {
      window.clearTimeout(timeout);
    }

    let result;
    try {
      result = await response.json();
    } catch {
      if (response.status >= 400 && response.status < 500 && response.status !== 408 && response.status !== 429) {
        this.persistRejected(attempt, 'The server rejected the order but returned no details.');
        throw new OrderSubmissionError(
          'The server rejected this order. Review it before trying again.',
          'rejected',
          'ORDER_REJECTED',
        );
      }
      throw new OrderSubmissionError(
        'The server response could not be read. The order outcome is unknown; retry this same order safely.',
        'unknown',
        'ORDER_RESPONSE_UNREADABLE',
      );
    }

    if (
      response.status === 409
      && result?.code === 'IDEMPOTENCY_KEY_REUSED'
    ) {
      this.persistAttempt({ ...attempt, state: 'conflict', error: result.message });
      this.notifyListeners({ type: 'attempt', local: true });
      throw new OrderSubmissionError(
        result.message || 'This key was already used for a different order. Contact the cashier.',
        'conflict',
        'IDEMPOTENCY_KEY_CONFLICT',
      );
    }

    if (!response.ok) {
      if (response.status >= 500 || response.status === 408 || response.status === 429) {
        throw new OrderSubmissionError(
          typeof result?.message === 'string'
            ? `${result.message} The order outcome is unknown; retry this same order safely.`
            : 'The server could not confirm the order. Its outcome is unknown; retry this same order safely.',
          'unknown',
          'ORDER_OUTCOME_UNKNOWN',
        );
      }
      const message = typeof result?.message === 'string'
        ? result.message
        : 'The server rejected this order. Review it before trying again.';
      this.persistRejected(attempt, message);
      this.notifyListeners({ type: 'attempt', local: true });
      throw new OrderSubmissionError(message, 'rejected', 'ORDER_REJECTED');
    }

    if (!result || result.status !== 'success' || !result.order) {
      throw new OrderSubmissionError(
        'The server response did not confirm the order. Its outcome is unknown; retry this same order safely.',
        'unknown',
        'ORDER_RESPONSE_INVALID',
      );
    }

    const order = this.validateSavedOrder(result.order);
    try {
      this.persistAttempt({ ...attempt, state: 'confirmed', order, error: null });
    } catch {
      throw new OrderSubmissionError(
        'The server created the order, but its confirmation could not be saved locally. Retry this same order safely.',
        'unknown',
        'ORDER_CONFIRMATION_NOT_SAVED',
      );
    }
    this.notifyListeners({ type: 'attempt', local: true });
    return order;
  }

  async startNewSession() {
    return this.withOrderLock(async () => {
      const attempt = this.getStoredAttempt();
      if (attempt && ['pending', 'conflict'].includes(attempt.state)) {
        throw new OrderSubmissionError(
          'This order may already have been received. Resolve it with the saved key before starting another customer session.',
          'unknown',
          'ORDER_OUTCOME_UNKNOWN',
        );
      }
      let sessionId;
      try {
        sessionId = this.createIdempotencyKey();
        localStorage.setItem(SESSION_STORAGE_KEY, sessionId);
        localStorage.removeItem(ATTEMPT_STORAGE_KEY);
      } catch {
        throw new OrderSubmissionError(
          'The previous order could not be safely resolved across tabs. A new customer session was not started.',
          'storage',
          'CROSS_TAB_COORDINATION_UNAVAILABLE',
        );
      }
      this.notifyListeners({ type: 'session', local: true, sessionId });
      return sessionId;
    });
  }

  /*
   * Order request validation and saved-order validation are kept below so all
   * requests pass through the same cross-tab lock before a key is persisted.
   */
  validateOrderData(orderData) {
    if (!orderData || !['DINE_IN', 'TAKE_OUT'].includes(orderData.order_type)) {
      throw new OrderSubmissionError(
        'Invalid order type. Please choose Dine In or Take Out.',
        'rejected',
      );
    }
    if (!['CASH', 'GCash'].includes(orderData.payment_method)) {
      throw new OrderSubmissionError('Invalid payment method. Please select Cash or GCash.', 'rejected');
    }
    if (!Array.isArray(orderData.items) || orderData.items.length === 0) {
      throw new OrderSubmissionError('Cannot submit an order with no items.', 'rejected');
    }

    const items = orderData.items.map((item) => {
      if (!item || !Number.isSafeInteger(item.product_id) || item.product_id <= 0) {
        throw new OrderSubmissionError(
          'An item is missing its valid product ID. Please remove it and add it again.',
          'rejected',
        );
      }
      if (!Number.isSafeInteger(item.quantity) || item.quantity <= 0) {
        throw new OrderSubmissionError('Each item quantity must be a positive whole number.', 'rejected');
      }
      if (
        item.selected_pizza_ids !== undefined
        && (!Array.isArray(item.selected_pizza_ids)
          || item.selected_pizza_ids.length !== 2
          || item.selected_pizza_ids.some((id) => !Number.isSafeInteger(id) || id <= 0))
      ) {
        throw new OrderSubmissionError(
          'Barkada Combo requires exactly two valid whole-pizza selections.',
          'rejected',
        );
      }
      return {
        product_id: item.product_id,
        quantity: item.quantity,
        ...(item.selected_pizza_ids
          ? { selected_pizza_ids: item.selected_pizza_ids }
          : {}),
      };
    });

    return {
      order_type: orderData.order_type,
      payment_method: orderData.payment_method,
      items,
    };
  }

  validateSavedOrder(savedOrder) {
    const total = Number(savedOrder.total ?? savedOrder.total_amount);
    const subtotal = Number(savedOrder.subtotal);
    if (
      typeof savedOrder.order_number !== 'string'
      || typeof savedOrder.created_at !== 'string'
      || Number.isNaN(Date.parse(savedOrder.created_at))
      || !Array.isArray(savedOrder.items)
      || !Number.isFinite(total)
      || !Number.isFinite(subtotal)
    ) {
      throw new OrderSubmissionError(
        'The server returned incomplete order details. The order outcome is unknown; retry this same order safely.',
        'unknown',
        'ORDER_RESPONSE_INCOMPLETE',
      );
    }

    const savedItems = savedOrder.items.map((item) => {
      const unitPrice = Number(item.unitPrice ?? item.unit_price);
      const itemSubtotal = Number(item.subtotal);
      if (!Number.isFinite(unitPrice) || !Number.isFinite(itemSubtotal)) {
        throw new OrderSubmissionError(
          'The server returned invalid item amounts. The order outcome is unknown; retry this same order safely.',
          'unknown',
          'ORDER_RESPONSE_INVALID',
        );
      }
      return { ...item, unitPrice, subtotal: itemSubtotal };
    });

    return { ...savedOrder, subtotal, total, items: savedItems };
  }

  createIdempotencyKey() {
    const cryptoApi = globalThis.crypto;
    if (typeof cryptoApi?.randomUUID === 'function') return cryptoApi.randomUUID();
    if (typeof cryptoApi?.getRandomValues !== 'function') {
      throw new OrderSubmissionError(
        'This browser cannot create a secure order retry key. No order was submitted.',
        'storage',
        'SECURE_KEY_UNAVAILABLE',
      );
    }
    const bytes = cryptoApi.getRandomValues(new Uint8Array(16));
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('');
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  }

  persistRejected(attempt, message) {
    this.persistAttempt({ ...attempt, state: 'rejected', error: message }, 'The server response was received, but its retry state could not be saved.');
  }

  persistAttempt(attempt, failureMessage = 'Order retry protection could not be saved.') {
    try {
      localStorage.setItem(ATTEMPT_STORAGE_KEY, JSON.stringify(attempt));
    } catch {
      throw new OrderSubmissionError(
        failureMessage,
        'storage',
        'ORDER_STORAGE_UNAVAILABLE',
      );
    }
  }
}

export const orderService = new OrderService();
