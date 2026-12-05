/* ==========================================================================
   Dough Me a Favor — Customer Self-Service Kiosk
   Main Application Logic
   ========================================================================== */

import { orderService } from './order-service.js';

// ---------------------------------------------------------------------------
// Menu Data
// ---------------------------------------------------------------------------
const API_BASE_URL = (window.DMF_API_BASE_URL || 'http://localhost:3000').replace(/\/+$/, '');
const PRODUCT_API_URL = `${API_BASE_URL}/api/products`;
const API_BASE_ORIGIN = new URL(`${API_BASE_URL}/`).origin;
let MENU = {};
let productsLoaded = false;
let menuLoadError = null;

// Original product images extracted from Menu.html (Base64).
const PRODUCT_IMAGES = {
  'Cheese Pizza|Slice': 'assets/product-images/transparent/cheese-pizza.png',
  'Cheese Pizza|Whole': 'assets/product-images/transparent/cheese-pizza.png',
  'Pepperoni Pizza|Slice': 'assets/product-images/transparent/pepperoni-pizza.png',
  'Pepperoni Pizza|Whole': 'assets/product-images/transparent/pepperoni-pizza.png',
  'Hawaiian Pizza|Slice': 'assets/product-images/transparent/hawaiian-pizza.png',
  'Hawaiian Pizza|Whole': 'assets/product-images/transparent/hawaiian-pizza.png',
  'All-Meat Pizza|Slice': 'assets/product-images/transparent/all-meat-pizza.png',
  'All-Meat Pizza|Whole': 'assets/product-images/transparent/all-meat-pizza.png',
  'Regular Fries|default': 'assets/product-images/transparent/regular-fries.png',
  'Cheese Fries|default': 'assets/product-images/transparent/cheese-fries.png',
  'Bacon Cheese Fries|default': 'assets/product-images/transparent/bacon-cheese-fries.png',
  'Classic Cheeseburger|default': 'assets/product-images/transparent/classic-cheeseburger.png',
  'Double Cheeseburger|default': 'assets/product-images/transparent/double-cheeseburger.png',
  'Crispy Chicken Burger|default': 'assets/product-images/transparent/crispy-chicken-burger.png',
  'Soft Drink|default': 'assets/product-images/transparent/soft-drinks.png',
  'Iced Tea|default': 'assets/product-images/transparent/ice-tea.png',
  'Lemonade|default': 'assets/product-images/transparent/lemonade.png',
  'Water|default': 'assets/product-images/transparent/water-gulaman.png',
  'Barkada Combo|default': 'assets/product-images/transparent/barkada-combo.png',
  'Burger Combo|default': 'assets/product-images/transparent/burger-combo.png',
};

// ---------------------------------------------------------------------------
// Application State
// ---------------------------------------------------------------------------
let state = {
  currentScreen: 'welcome',
  orderType: null,
  cart: [],
  activeCategory: null,
};
let isSubmittingOrder = false;
let receiptAnimationTimer = null;
let isPrintingReceipt = false;
let printerSound = null;
let printerSoundMuted = false;
let receiptReturnFocus = null;
let receiptBackgroundState = [];
let receiptPreviousBodyOverflow = '';
let currentSavedOrder = null;
let orderStorageWarningShown = false;
let crossTabCoordination = {
  available: false,
  initialized: false,
  tabId: null,
  sessionId: null,
  blocked: false,
  message: 'Checking cross-tab order safety…',
};
const RECEIPT_PRINT_STEP_MS = 110;

// ---------------------------------------------------------------------------
// DOM Elements
// ---------------------------------------------------------------------------
const screens = {};
const els = {};

function initDOM() {
  document.querySelectorAll('.screen').forEach((s) => {
    screens[s.id] = s;
  });
  els.cartCount = document.getElementById('cartCount');
  els.cartItems = document.getElementById('cartItems');
  els.productGrid = document.getElementById('productGrid');
  els.orderTypeBadge = document.getElementById('orderTypeBadge');
  els.categoryContainer = document.getElementById('categoryContainer');
  els.menuSearchInput = document.getElementById('menuSearchInput');
  els.clearMenuSearch = document.getElementById('clearMenuSearch');
  els.cartStickyCount = document.getElementById('cartStickyCount');
  els.cartStickyTotal = document.getElementById('cartStickyTotal');
  els.btnViewOrder = document.getElementById('btnViewOrder');
  els.paymentSelected = null;
  els.receiptContent = document.getElementById('receiptContent');
  els.receiptStatus = document.getElementById('receiptStatus');
  els.receiptContainer = document.getElementById('receiptContainer');
  els.receiptDim = document.getElementById('receiptDim');
  els.printerPaper = document.getElementById('printerPaper');
  els.receiptPreviewContent = document.getElementById('receiptPreviewContent');
  els.printerMuteButton = document.getElementById('btnMutePrinter');
  els.cancelPrintingButton = document.getElementById('btnCancelPrinting');
  els.confirmationOrderNumber = document.getElementById('confirmationOrderNumber');
  els.instructionOrderNumber = document.getElementById('instructionOrderNumber');
}
// ---------------------------------------------------------------------------
// Screen Navigation
// ---------------------------------------------------------------------------
function showScreen(screenId) {
  if (state.currentScreen === 'printing' && screenId !== 'printing') {
    cleanupReceiptAnimation();
  }

  Object.values(screens).forEach((s) => {
    s.classList.remove('active');
  });

  if (screenId === 'welcome') {
    const welcomeScreen = screens['welcome-screen'];
    if (!welcomeScreen) throw new Error(`Unknown screen: ${screenId}`);
    document.querySelectorAll('#orderPanel .panel-state').forEach((panel) => {
      panel.classList.remove('active');
    });
    welcomeScreen.classList.add('active');
    state.currentScreen = screenId;
    return;
  }

  const menuScreen = screens['menu-screen'];
  const panelIds = {
    menu: 'cart-screen',
    printing: 'receipt-screen',
    'receipt-ready': 'receipt-ready-screen',
    'final-instruction': 'instruction-screen',
  };
  const targetId = panelIds[screenId] || `${screenId}-screen`;
  const target = document.getElementById(targetId);
  if (!menuScreen || !target || !target.classList.contains('panel-state')) {
    throw new Error(`Unknown screen: ${screenId}`);
  }

  menuScreen.classList.add('active');
  document.querySelectorAll('#orderPanel .panel-state').forEach((panel) => {
    panel.classList.remove('active');
  });
  target.classList.add('active');
  state.currentScreen = screenId;
}

function navigateTo(screenId) {
  showScreen(screenId);
  switch (screenId) {
    case 'menu':
      renderMenu();
      updateCartUI();
      break;
    case 'cart':
      renderCart();
      break;
    case 'payment':
      renderPayment();
      break;
    case 'confirmation':
      renderConfirmation();
      break;
    case 'printing':
      startReceiptAnimation();
      break;
    case 'receipt-ready':
      renderReceiptReady();
      break;
    case 'instruction':
    case 'final-instruction':
      renderInstruction();
      break;
  }
}

function normalizeProduct(record) {
  if (!record || typeof record.name !== 'string' || typeof record.category !== 'string') {
    throw new Error('The product API returned a product without a name or category.');
  }
  const unitPriceCents = moneyToCents(record.price);
  const unitPrice = unitPriceCents / 100;
  if (!Number.isFinite(unitPrice) || unitPrice < 0 || typeof record.is_available !== 'boolean') {
    throw new Error(`The product API returned invalid price or availability data for ${record.name}.`);
  }
  if (!Number.isSafeInteger(record.id) || record.id <= 0) {
    throw new Error(`The product API returned an invalid ID for ${record.name}.`);
  }

  let name = record.name.trim();
  let variation = '';
  if (record.category === 'Pizza') {
    const match = name.match(/^(.*?)\s+\((Slice|Whole)\)$/);
    if (!match) {
      throw new Error(`The product API returned an unclear pizza variation for ${name}.`);
    }
    [, name, variation] = match;
  }

  const product = {
    id: record.id,
    name,
    variation,
    unitPrice,
    unitPriceCents,
    category: record.category.trim(),
    available: record.is_available,
    imageUrl: typeof record.image_url === 'string' && record.image_url.trim()
      ? new URL(record.image_url, `${API_BASE_ORIGIN}/`).href
      : '',
  };

  if (product.category === 'Combos' && /^Burger Combo$/i.test(product.name)) {
    product.combo = 'Classic Cheeseburger + Fries + Soft Drink';
  } else if (isBarkadaCombo(product)) {
    product.combo = 'Choose 2 whole pizzas + Large Fries + 4 Soft Drinks';
  }
  return product;
}

function isBarkadaCombo(product) {
  return product.category === 'Combos' && /^Barkada Combo(?:\b|$)/i.test(product.name);
}

function allMenuProducts() {
  return Object.values(MENU).flat();
}

function getBarkadaCombo() {
  return allMenuProducts().find(isBarkadaCombo);
}

function populateBarkadaPizzaOptions() {
  const pizzas = (MENU.Pizza || []).filter(
    (product) => product.variation === 'Whole' && product.available,
  );
  ['barkadaPizzaOne', 'barkadaPizzaTwo'].forEach((id) => {
    const select = document.getElementById(id);
    select.replaceChildren(new Option('Select a pizza', ''));
    pizzas.forEach((product) => select.add(new Option(product.name, String(product.id))));
    select.disabled = pizzas.length === 0;
  });

  const combo = getBarkadaCombo();
  const description = document.getElementById('barkadaComboDescription');
  description.textContent = combo
    ? `Select two whole pizzas. Fixed combo price: ₱${formatCents(combo.unitPriceCents)}.`
    : 'This combo is currently unavailable.';
  document.getElementById('btnAddBarkadaCombo').textContent = combo
    ? `Add Combo to Cart — ₱${formatCents(combo.unitPriceCents)}`
    : 'Combo unavailable';
  updateBarkadaSelection();
}

async function loadMenuProducts() {
  menuLoadError = null;
  productsLoaded = false;
  MENU = {};
  if (state.currentScreen === 'menu') renderMenu();

  try {
    const response = await fetch(PRODUCT_API_URL);
    if (!response.ok) throw new Error(`Menu request failed with status ${response.status}.`);
    const result = await response.json();
    if (result.status !== 'success' || !Array.isArray(result.products) || result.products.length === 0) {
      throw new Error('The product API returned an invalid or empty menu.');
    }

    const nextMenu = {};
    result.products.forEach((record) => {
      const product = normalizeProduct(record);
      if (!nextMenu[product.category]) nextMenu[product.category] = [];
      nextMenu[product.category].push(product);
    });

    MENU = nextMenu;
    productsLoaded = true;
    populateBarkadaPizzaOptions();
  } catch (error) {
    menuLoadError = error;
    console.error('Unable to load kiosk products:', error);
  } finally {
    if (state.currentScreen === 'menu') renderMenu();
  }
}

// ---------------------------------------------------------------------------
// Cart Logic
// ---------------------------------------------------------------------------
function cartItemId(name, variation) {
  return `${name}|${variation || 'default'}`;
}

function addToCart(name, variation, unitPrice) {
  if (isOrderAttemptLocked()) {
    showToast('This order may already have been received. Retry it safely before changing the cart.');
    return;
  }
  const product = allMenuProducts().find(
    (candidate) => candidate.name === name && candidate.variation === (variation || ''),
  );
  if (!product || !product.available) {
    showToast('This product is currently unavailable.');
    return;
  }
  const id = cartItemId(name, variation);
  const existing = state.cart.find((i) => i.id === id);
  if (existing) {
    existing.quantity += 1;
  } else {
    state.cart.push({
      id,
      product_id: product.id,
      name,
      variation: variation || '',
      quantity: 1,
      unitPrice: product.unitPriceCents / 100,
      unitPriceCents: product.unitPriceCents,
    });
  }
  updateCartUI();
  showToast(`Added ${name}${variation ? ' (' + variation + ')' : ''} to cart`);
}

function increaseQty(id) {
  if (isOrderAttemptLocked()) return;
  const item = state.cart.find((i) => i.id === id);
  if (item) {
    item.quantity += 1;
    updateCartUI();
  }
}

function decreaseQty(id) {
  if (isOrderAttemptLocked()) return;
  const item = state.cart.find((i) => i.id === id);
  if (item) {
    item.quantity -= 1;
    if (item.quantity <= 0) {
      removeFromCart(id);
    } else {
      updateCartUI();
    }
  }
}

function removeFromCart(id) {
  if (isOrderAttemptLocked()) return;
  state.cart = state.cart.filter((i) => i.id !== id);
  updateCartUI();
}

function getCartTotals() {
  const subtotalCents = state.cart.reduce(
    (sum, item) => sum + (item.unitPriceCents ?? moneyToCents(item.unitPrice)) * item.quantity,
    0,
  );
  if (!Number.isSafeInteger(subtotalCents)) {
    throw new Error('The cart total exceeds the supported amount.');
  }
  const subtotal = subtotalCents / 100;
  return {
    subtotal,
    total: subtotal,
    subtotalCents,
    totalCents: subtotalCents,
    itemCount: state.cart.reduce((sum, item) => sum + item.quantity, 0),
  };
}

// ---------------------------------------------------------------------------
// Menu Rendering
// ---------------------------------------------------------------------------
function renderMenu() {
  els.categoryContainer.replaceChildren();
  els.productGrid.replaceChildren();
  if (!productsLoaded) {
    const message = document.createElement('div');
    message.className = 'no-products-found';
    message.setAttribute('role', menuLoadError ? 'alert' : 'status');
    message.textContent = menuLoadError
      ? 'We could not load the menu. Check your connection and try again.'
      : 'Loading menu...';
    els.productGrid.appendChild(message);
    if (menuLoadError) {
      const retryButton = document.createElement('button');
      retryButton.className = 'btn-add';
      retryButton.type = 'button';
      retryButton.textContent = 'Retry';
      retryButton.addEventListener('click', loadMenuProducts);
      els.productGrid.appendChild(retryButton);
    }
    return;
  }

  const categories = Object.keys(MENU);
  const orderAttemptLocked = isOrderAttemptLocked();

  const allBtn = document.createElement('button');
  allBtn.className = 'cat-btn' + (!state.activeCategory ? ' active' : '');
  allBtn.textContent = 'All';
  allBtn.onclick = () => {
    state.activeCategory = null;
    renderMenu();
  };
  els.categoryContainer.appendChild(allBtn);

  categories.forEach((cat) => {
    const btn = document.createElement('button');
    btn.className = 'cat-btn' + (state.activeCategory === cat ? ' active' : '');
    btn.textContent = cat;
    btn.onclick = () => {
      state.activeCategory = state.activeCategory === cat ? null : cat;
      renderMenu();
    };
    els.categoryContainer.appendChild(btn);
  });

  els.productGrid.innerHTML = '';

  let productsToShow = [];
  if (!state.activeCategory) {
    categories.forEach((cat) => {
      productsToShow = productsToShow.concat(
        MENU[cat].map((p) => ({ ...p, category: cat }))
      );
    });
  } else {
    productsToShow = MENU[state.activeCategory].map((p) => ({ ...p, category: state.activeCategory }));
  }

  const searchQuery = els.menuSearchInput.value.trim().toLocaleLowerCase();
  els.clearMenuSearch.hidden = searchQuery.length === 0;
  if (searchQuery) {
    productsToShow = productsToShow.filter((product) =>
      `${product.name} ${product.variation}`.toLocaleLowerCase().includes(searchQuery)
    );
  }

  if (productsToShow.length === 0) {
    els.productGrid.innerHTML = '<div class="no-products-found" role="status">No products found</div>';
  }

  productsToShow.forEach((product) => {
    const card = document.createElement('div');
    card.className = 'product-card';

    const imageName = isBarkadaCombo(product) ? 'Barkada Combo' : product.name;
    const imageKey = `${imageName}|${product.variation || 'default'}`;
    const imageSrc = product.imageUrl || PRODUCT_IMAGES[imageKey];
    let image;
    if (imageSrc) {
      image = document.createElement('img');
      image.src = imageSrc;
      image.alt = product.name;
      image.className = 'product-image';
      image.loading = 'lazy';
    } else {
      image = document.createElement('div');
      image.className = 'product-missing';
      image.append('Image not available', document.createElement('br'), product.name);
    }

    const info = document.createElement('div');
    info.className = 'product-info';
    const name = document.createElement('div');
    name.className = 'product-name';
    name.textContent = product.name;
    info.appendChild(name);
    if (product.variation) {
      const variation = document.createElement('div');
      variation.className = 'product-variation';
      variation.textContent = product.variation;
      info.appendChild(variation);
    }
    if (product.combo) {
      const combo = document.createElement('div');
      combo.className = 'product-variation';
      combo.style.color = 'var(--flame)';
      combo.style.fontSize = '0.8rem';
      combo.textContent = product.combo;
      info.appendChild(combo);
    }
    const price = document.createElement('div');
    price.className = 'product-price';
    price.textContent = `₱${formatCents(product.unitPriceCents)}`;
    info.appendChild(price);

    const addButton = document.createElement('button');
    addButton.className = 'btn-add';
    addButton.type = 'button';
    addButton.textContent = !product.available
      ? 'Unavailable'
      : orderAttemptLocked
        ? 'Order Pending'
        : 'Add to Cart';
    addButton.disabled = !product.available || orderAttemptLocked;
    if (product.available) {
      addButton.addEventListener('click', () => {
        if (isBarkadaCombo(product)) openBarkadaModal();
        else addToCart(product.name, product.variation, product.unitPrice);
      });
    }

    card.append(image, info, addButton);

    els.productGrid.appendChild(card);
  });

  if (els.orderTypeBadge) {
    els.orderTypeBadge.textContent = state.orderType === 'DINE_IN' ? 'DINE IN' : 'TAKE OUT';
  }
}

function openBarkadaModal() {
  const combo = getBarkadaCombo();
  if (!combo || !combo.available) {
    showToast('Barkada Combo is currently unavailable.');
    return;
  }
  const modal = document.getElementById('barkadaModal');
  const firstPizza = document.getElementById('barkadaPizzaOne');
  const secondPizza = document.getElementById('barkadaPizzaTwo');
  firstPizza.value = '';
  secondPizza.value = '';
  updateBarkadaSelection();
  modal.classList.add('active');
  modal.setAttribute('aria-hidden', 'false');
  firstPizza.focus();
}

function closeBarkadaModal() {
  const modal = document.getElementById('barkadaModal');
  modal.classList.remove('active');
  modal.setAttribute('aria-hidden', 'true');
}

function updateBarkadaSelection() {
  const combo = getBarkadaCombo();
  const selections = [
    document.getElementById('barkadaPizzaOne').value,
    document.getElementById('barkadaPizzaTwo').value,
  ];
  const availablePizzas = new Set(
    (MENU.Pizza || [])
      .filter((product) => product.variation === 'Whole' && product.available)
      .map((product) => String(product.id)),
  );
  const selectedCount = selections.filter((pizza) => availablePizzas.has(pizza)).length;
  document.getElementById('barkadaSelectionCount').textContent =
    `${selectedCount} of 2 whole pizzas selected`;
  document.getElementById('btnAddBarkadaCombo').disabled =
    selectedCount !== 2 || !combo || !combo.available;
}

function addBarkadaComboToCart() {
  if (isOrderAttemptLocked()) {
    showToast('This order may already have been received. Retry it safely before changing the cart.');
    return;
  }
  const selectedPizzaIds = [
    document.getElementById('barkadaPizzaOne').value,
    document.getElementById('barkadaPizzaTwo').value,
  ].map(Number);
  const combo = getBarkadaCombo();
  const availablePizzas = new Map(
    (MENU.Pizza || [])
      .filter((product) => product.variation === 'Whole' && product.available)
      .map((product) => [product.id, product]),
  );
  if (
    !combo
    || !combo.available
    || selectedPizzaIds.some((pizzaId) => !availablePizzas.has(pizzaId))
    || selectedPizzaIds.length !== 2
  ) {
    showToast('Please select exactly two whole pizzas.');
    return;
  }

  const selections = selectedPizzaIds.map((pizzaId) => availablePizzas.get(pizzaId).name);
  const name = combo.name;
  const variation = `Pizzas: ${selections.join(' + ')}`;
  const id = cartItemId(name, variation);
  const existing = state.cart.find((item) => item.id === id);
  if (existing) {
    existing.quantity += 1;
  } else {
    state.cart.push({
      id,
      product_id: combo.id,
      selected_pizza_ids: selectedPizzaIds,
      name,
      variation,
      quantity: 1,
      unitPrice: combo.unitPriceCents / 100,
      unitPriceCents: combo.unitPriceCents,
    });
  }

  closeBarkadaModal();
  updateCartUI();
  showToast(`Added Barkada Combo (${selections.join(' + ')}) to cart`);
}

// ---------------------------------------------------------------------------
// Cart Rendering
// ---------------------------------------------------------------------------
function renderCart() {
  els.cartItems.innerHTML = '';

  if (state.cart.length === 0) {
    els.cartItems.innerHTML = `
      <div class="cart-empty">
        <div class="cart-empty-icon">🛒</div>
        <div class="cart-empty-title">Your cart is empty</div>
        <div class="cart-empty-text">Add some delicious items to get started!</div>
      </div>
    `;
    return;
  }

  state.cart.forEach((item) => {
    const itemEl = document.createElement('div');
    itemEl.className = 'cart-item';
    const itemHeader = document.createElement('div');
    itemHeader.className = 'cart-item-header';
    const itemDetails = document.createElement('div');
    const itemName = document.createElement('div');
    itemName.className = 'cart-item-name';
    itemName.textContent = item.name;
    itemDetails.appendChild(itemName);
    if (item.variation) {
      const variation = document.createElement('div');
      variation.className = 'cart-item-variation';
      variation.textContent = item.variation;
      itemDetails.appendChild(variation);
    }

    const removeButton = createCartActionButton('remove', item.id, `Remove ${item.name}`);
    removeButton.className = 'cart-item-remove';
    removeButton.textContent = '×';
    itemHeader.append(itemDetails, removeButton);

    const itemRow = document.createElement('div');
    itemRow.className = 'cart-item-row';
    const unitPrice = document.createElement('span');
    unitPrice.className = 'cart-item-price';
    unitPrice.textContent = `₱${formatCents(item.unitPriceCents ?? moneyToCents(item.unitPrice))} each`;

    const quantityControls = document.createElement('div');
    quantityControls.className = 'cart-item-qty-controls';
    const decreaseButton = createCartActionButton('decrease', item.id, `Decrease ${item.name} quantity`);
    decreaseButton.className = 'qty-btn qty-minus';
    decreaseButton.textContent = '−';
    const quantity = document.createElement('div');
    quantity.className = 'qty-value';
    quantity.textContent = String(item.quantity);
    const increaseButton = createCartActionButton('increase', item.id, `Increase ${item.name} quantity`);
    increaseButton.className = 'qty-btn qty-plus';
    increaseButton.textContent = '+';
    quantityControls.append(decreaseButton, quantity, increaseButton);

    const itemSubtotal = document.createElement('span');
    itemSubtotal.className = 'cart-item-subtotal';
    itemSubtotal.textContent = `₱${formatCents(
      (item.unitPriceCents ?? moneyToCents(item.unitPrice)) * item.quantity,
    )}`;
    itemRow.append(unitPrice, quantityControls, itemSubtotal);
    itemEl.append(itemHeader, itemRow);
    els.cartItems.appendChild(itemEl);
  });
}

function createCartActionButton(action, itemId, label) {
  const button = document.createElement('button');
  button.type = 'button';
  button.dataset.cartAction = action;
  button.dataset.cartId = itemId;
  button.setAttribute('aria-label', label);
  button.disabled = isOrderAttemptLocked();
  return button;
}

// ---------------------------------------------------------------------------
// Payment Rendering
// ---------------------------------------------------------------------------
function renderPayment() {
  const totals = getCartTotals();
  const attempt = getStoredOrderAttempt();
  const locked = ['pending', 'conflict', 'unavailable'].includes(attempt?.state);
  const ownsPendingAttempt = attempt?.state === 'pending'
    && attempt.ownerTabId === crossTabCoordination.tabId;
  document.getElementById('paymentSummary').innerHTML = `
    <div class="payment-summary-row"><span>Subtotal</span><span>₱${formatCents(totals.subtotalCents)}</span></div>
    <div class="payment-summary-row total-row"><span>Total</span><span>₱${formatCents(totals.totalCents)}</span></div>
  `;

  els.paymentSelected = null;
  document.querySelectorAll('.payment-option').forEach((opt) => {
    opt.classList.remove('selected');
    const radio = opt.querySelector('input[type="radio"]');
    radio.checked = false;
    radio.disabled = locked || isCrossTabBlocked();
  });
  const confirmButton = document.getElementById('btnConfirmPayment');
  confirmButton.disabled = isCrossTabBlocked() || (locked && !ownsPendingAttempt)
    || state.cart.length === 0 || !els.paymentSelected;
  confirmButton.textContent = attempt?.state === 'pending'
    ? 'Retry Order Safely'
    : attempt?.state === 'rejected'
      ? 'Try Again'
      : 'Confirm Order';
  const notice = document.getElementById('orderAttemptNotice');
  notice.hidden = !locked && attempt?.state !== 'rejected';
  notice.textContent = attempt?.state === 'conflict'
    ? 'This order key conflicts with a different request. Do not start another order; contact the cashier.'
    : attempt?.state === 'unavailable'
      ? attempt.error
      : attempt?.state === 'pending'
        ? 'The previous submission may have reached the server. Retry this exact order to retrieve its result; do not submit a different order.'
        : attempt?.state === 'rejected'
          ? attempt.error || 'The server rejected this order. Review it before retrying.'
          : '';
}

window.appAddToCart = (name, variation, price) => {
  addToCart(name, variation, price);
};
window.appOpenBarkadaModal = openBarkadaModal;

function updateCartUI() {
  const totals = getCartTotals();
  const countEls = document.querySelectorAll('#cartCount, #cartStickyCount');
  countEls.forEach((el) => {
    el.textContent = totals.itemCount;
  });
  const totalEls = document.querySelectorAll('#menuCartTotal, #cartStickyTotal');
  totalEls.forEach((el) => {
    el.textContent = formatCents(totals.totalCents);
  });
  const headerCart = document.getElementById('btnHeaderCart');
  if (headerCart) {
    const itemLabel = `${totals.itemCount} ${totals.itemCount === 1 ? 'item' : 'items'}`;
    headerCart.setAttribute('aria-label', `Shopping cart, ${itemLabel}, total ₱${formatCents(totals.totalCents)}`);
  }
  document.getElementById('cartSubtotal').textContent = formatCents(totals.subtotalCents);
  document.getElementById('cartGrandTotal').textContent = formatCents(totals.totalCents);
  const viewOrderBtn = document.getElementById('btnViewOrder');
  const proceedBtn = document.getElementById('btnProceedPayment');
  if (viewOrderBtn) {
    viewOrderBtn.disabled = totals.itemCount === 0;
  }
  if (proceedBtn) {
    proceedBtn.disabled = totals.itemCount === 0;
  }
  renderCart();
}

// ---------------------------------------------------------------------------
// Order Creation
// ---------------------------------------------------------------------------
async function createOrder() {
  if (isSubmittingOrder) return;
  if (isCrossTabBlocked()) {
    showToast(crossTabCoordination.message || 'Order submission is blocked until cross-tab safety is restored.');
    return;
  }
  if (!els.paymentSelected) {
    showToast('Please select a payment method.');
    return;
  }

  const items = state.cart.map((item) => ({
    product_id: item.product_id,
    quantity: item.quantity,
    ...(item.selected_pizza_ids ? { selected_pizza_ids: item.selected_pizza_ids } : {}),
  }));

  isSubmittingOrder = true;
  document.getElementById('btnConfirmPayment').disabled = true;
  try {
    const order = await orderService.createOrder({
      order_type: state.orderType,
      items,
      payment_method: els.paymentSelected,
      expectedSessionId: crossTabCoordination.sessionId,
    });

    currentSavedOrder = order;
    try {
      sessionStorage.setItem('dmf_last_order', JSON.stringify(order));
    } catch (storageError) {
      console.warn('Unable to cache the confirmed order in session storage:', storageError);
    }
    state.cart = [];
    updateCartUI();
    navigateTo('confirmation');
  } catch (err) {
    const message = err.message || 'Unable to submit your order.';
    showToast(message);
    const notice = document.getElementById('orderAttemptNotice');
    const confirmButton = document.getElementById('btnConfirmPayment');
    if (err.outcome === 'unknown') {
      notice.hidden = false;
      notice.textContent = `${message} Do not start a new order. Use Retry Order Safely with the same details.`;
      confirmButton.textContent = 'Retry Order Safely';
      confirmButton.disabled = false;
      document.querySelectorAll('.payment-option input[type="radio"]').forEach((radio) => {
        radio.disabled = true;
      });
    } else if (err.outcome === 'conflict') {
      notice.hidden = false;
      notice.textContent = `${message} Do not submit a different order; contact the cashier.`;
      confirmButton.textContent = 'Order Needs Assistance';
      confirmButton.disabled = true;
      document.querySelectorAll('.payment-option input[type="radio"]').forEach((radio) => {
        radio.disabled = true;
      });
    } else if (err.outcome === 'rejected') {
      notice.hidden = false;
      notice.textContent = 'The server rejected this order. Review the cart and payment method before retrying.';
      confirmButton.textContent = 'Try Again';
      document.querySelectorAll('.payment-option input[type="radio"]').forEach((radio) => {
        radio.disabled = false;
      });
    } else if (err.outcome === 'busy' || err.outcome === 'storage') {
      handleCrossTabUpdate();
      if (err.outcome === 'busy' && err.code !== 'STALE_ORDER_SESSION'
        && !crossTabCoordination.blocked) {
        crossTabCoordination.blocked = true;
        crossTabCoordination.message = message;
        updateCrossTabControls();
      }
    }
  } finally {
    isSubmittingOrder = false;
    const confirmButton = document.getElementById('btnConfirmPayment');
    if (!document.getElementById('orderAttemptNotice').hidden) {
      confirmButton.disabled = isCrossTabBlocked()
        || confirmButton.textContent === 'Order Needs Assistance';
    } else {
      confirmButton.disabled = isCrossTabBlocked() || !els.paymentSelected;
    }
  }
}

// ---------------------------------------------------------------------------
// Confirmation Screen
// ---------------------------------------------------------------------------
function renderConfirmation() {
  const lastOrder = getLastOrder();
  if (!lastOrder) {
    navigateTo('welcome');
    return;
  }

  document.getElementById('confirmationOrderNumber').textContent =
  lastOrder.display_order_number ?? lastOrder.order_number;

  const typeLabel = lastOrder.order_type === 'DINE_IN' ? 'Dine In' : 'Take Out';
  const itemsHtml = lastOrder.items
    .map(
      (item) => `
      <div class="confirmation-item">
        <span>${escapeHtml(item.name)}${item.variation ? ' (' + escapeHtml(item.variation) + ')' : ''} × ${item.quantity}</span>
        <span>₱${formatCents(moneyToCents(item.subtotal))}</span>
      </div>
    `
    )
    .join('');

  document.getElementById('confirmationDetails').innerHTML = `
    <div class="confirmation-row"><span>Order Type</span><span>${typeLabel}</span></div>
    <div class="confirmation-row"><span>Date</span><span>${formatDateTime(lastOrder.created_at)}</span></div>
    <div class="confirmation-row"><span>Payment Method</span><span>${escapeHtml(lastOrder.payment_method)}</span></div>
    <div class="confirmation-items">${itemsHtml}</div>
    <div class="confirmation-row total-row"><span>Total</span><span>₱${formatCents(moneyToCents(lastOrder.total))}</span></div>
    <div class="confirmation-status">Payment Status: ${escapeHtml(lastOrder.payment_status || 'PENDING')}</div>
  `;
}


// ---------------------------------------------------------------------------
// Receipt Screen
// ---------------------------------------------------------------------------
function openReceiptModal() {
  receiptReturnFocus = document.activeElement instanceof HTMLElement
    ? document.activeElement
    : null;
  receiptBackgroundState = [...document.body.children]
    .filter((element) => element !== els.receiptDim && element !== els.receiptContainer)
    .map((element) => ({ element, inert: element.inert }));
  receiptBackgroundState.forEach(({ element }) => {
    element.inert = true;
  });
  receiptPreviousBodyOverflow = document.body.style.overflow;
  document.body.style.overflow = 'hidden';
  els.receiptDim.classList.add('active');
  els.receiptDim.setAttribute('aria-hidden', 'false');
  els.receiptContainer.setAttribute('aria-hidden', 'false');
  els.cancelPrintingButton.focus();
}

function closeReceiptModal(restoreFocus = true) {
  receiptBackgroundState.forEach(({ element, inert }) => {
    element.inert = inert;
  });
  receiptBackgroundState = [];
  document.body.style.overflow = receiptPreviousBodyOverflow;
  receiptPreviousBodyOverflow = '';
  els.receiptDim.classList.remove('active');
  els.receiptDim.setAttribute('aria-hidden', 'true');
  els.receiptContainer.setAttribute('aria-hidden', 'true');

  const returnFocus = receiptReturnFocus;
  receiptReturnFocus = null;
  if (restoreFocus && returnFocus?.isConnected && !returnFocus.closest('[inert]')) {
    returnFocus.focus({ preventScroll: true });
  }
}

function trapReceiptModalFocus(event) {
  if (!isPrintingReceipt || event.key !== 'Tab') return;
  const focusable = [...els.receiptContainer.querySelectorAll(
    'a[href], button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])',
  )].filter((element) => !element.hidden && element.getClientRects().length > 0);

  if (focusable.length === 0) {
    event.preventDefault();
    els.receiptContainer.focus();
    return;
  }
  const first = focusable[0];
  const last = focusable[focusable.length - 1];
  if (event.shiftKey && (document.activeElement === first || !els.receiptContainer.contains(document.activeElement))) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && (document.activeElement === last || !els.receiptContainer.contains(document.activeElement))) {
    event.preventDefault();
    first.focus();
  }
}

function startReceiptAnimation() {
  if (isPrintingReceipt) return;

  const lastOrder = getLastOrder();
  if (!lastOrder) {
    navigateTo('welcome');
    return;
  }

  cleanupReceiptAnimation(false);
  isPrintingReceipt = true;
  printerSoundMuted = false;
  els.receiptContent.innerHTML = buildThermalReceipt(lastOrder);
  const revealItems = [...els.receiptContent.querySelectorAll('.receipt-reveal')];
  revealItems.forEach((item) => item.classList.add('receipt-reveal-hidden'));
  els.printerPaper.style.height = '0px';
  els.receiptStatus.textContent = 'Printing receipt...';
  openReceiptModal();
  updatePrinterMuteButton(false);
  startPrinterSound(Math.max(1800, 400 + revealItems.length * RECEIPT_PRINT_STEP_MS));

  let visibleItems = 0;
  const feedNextItem = () => {
    if (!isPrintingReceipt) return;
    if (visibleItems >= revealItems.length) {
      finishReceiptAnimation();
      return;
    }

    const item = revealItems[visibleItems];
    item.classList.remove('receipt-reveal-hidden');
    const paperHeight = item.offsetTop + item.offsetHeight + 10;
    els.printerPaper.style.height = `${Math.max(28, paperHeight)}px`;
    visibleItems += 1;
    receiptAnimationTimer = window.setTimeout(feedNextItem, RECEIPT_PRINT_STEP_MS);
  };

  receiptAnimationTimer = window.setTimeout(feedNextItem, 220);
}

function buildThermalReceipt(order) {
  const items = order.items.map((item) => {
    const name = escapeHtml(item.name);
    const variation = item.variation
      ? `<span class="thermal-item-variation">${escapeHtml(item.variation)}</span>`
      : '';
    const unitPriceCents = moneyToCents(item.unitPrice ?? item.unit_price);
    const itemSubtotalCents = moneyToCents(item.subtotal);
    return `
      <article class="thermal-item receipt-reveal">
        <div class="thermal-item-heading"><span>${name}${variation}</span><strong>×${item.quantity}</strong></div>
        <div class="thermal-item-prices"><span>₱${formatCents(unitPriceCents)} each</span><strong>₱${formatCents(itemSubtotalCents)}</strong></div>
      </article>
    `;
  }).join('');
  const orderType = order.order_type === 'DINE_IN' ? 'DINE IN' : 'TAKE OUT';
  const paymentStatus = order.payment_status || 'PENDING';

  return `
    <article class="thermal-receipt">
      <header class="thermal-receipt-header">
        <img class="thermal-receipt-logo receipt-reveal" src="assets/logo.png" alt="Dough Me a Favor logo">
        <h2 class="receipt-reveal">DOUGH ME A FAVOR</h2>
        <p class="receipt-reveal">RESTAURANT / KIOSK</p>
        <p class="receipt-reveal">Thank you for choosing us!</p>
      </header>
      <div class="thermal-divider receipt-reveal"></div>
      <dl class="thermal-meta">
        <div class="receipt-reveal"><dt>Order number</dt><dd>${escapeHtml(order.display_order_number ?? order.order_number)}</dd></div>
        <div class="receipt-reveal"><dt>Date &amp; time</dt><dd>${escapeHtml(formatDateTime(order.created_at))}</dd></div>
        <div class="receipt-reveal"><dt>Order type</dt><dd>${orderType}</dd></div>
        <div class="receipt-reveal"><dt>Payment method</dt><dd>${escapeHtml(order.payment_method)}</dd></div>
        <div class="receipt-reveal"><dt>Payment status</dt><dd>${escapeHtml(paymentStatus)}</dd></div>
      </dl>
      <div class="thermal-divider receipt-reveal"></div>
      <section class="thermal-items" aria-label="Ordered items">
        ${items}
      </section>
      <div class="thermal-divider receipt-reveal"></div>
      <dl class="thermal-totals">
        <div class="receipt-reveal"><dt>Subtotal</dt><dd>₱${formatCents(moneyToCents(order.subtotal))}</dd></div>
        <div class="thermal-total receipt-reveal"><dt>Total</dt><dd>₱${formatCents(moneyToCents(order.total))}</dd></div>
      </dl>
      <div class="thermal-divider receipt-reveal"></div>
      <footer class="thermal-receipt-footer">
        <p class="receipt-reveal">Please present this order number to the cashier for payment verification.</p>
        <strong class="receipt-reveal">THANK YOU!</strong>
      </footer>
    </article>
  `;
}

function renderReceiptReady() {
  const lastOrder = getLastOrder();
  if (!lastOrder) {
    navigateTo('welcome');
    return;
  }
  els.receiptPreviewContent.innerHTML = buildThermalReceipt(lastOrder);
  document.querySelector('.receipt-preview-scroll').scrollTop = 0;
  document.getElementById('btnCloseReceipt').focus({ preventScroll: true });
}

function finishReceiptAnimation() {
  receiptAnimationTimer = null;
  isPrintingReceipt = false;
  stopPrinterSound();
  navigateTo('receipt-ready');
}

function cleanupReceiptAnimation(restoreFocus = true) {
  if (receiptAnimationTimer !== null) {
    window.clearTimeout(receiptAnimationTimer);
    receiptAnimationTimer = null;
  }
  isPrintingReceipt = false;
  stopPrinterSound();
  if (els.receiptDim && els.receiptContainer) closeReceiptModal(restoreFocus);
  if (els.printerPaper) els.printerPaper.style.height = '0px';
}

function cancelReceiptAnimation() {
  if (!isPrintingReceipt) return;
  navigateTo('receipt-ready');
}

function startPrinterSound(durationMs) {
  const AudioContextClass = window.AudioContext || window.webkitAudioContext;
  if (!AudioContextClass) {
    updatePrinterMuteButton(true);
    return;
  }

  try {
    const context = new AudioContextClass();
    const masterGain = context.createGain();
    masterGain.gain.value = printerSoundMuted ? 0 : 0.045;
    masterGain.connect(context.destination);
    const sound = { context, masterGain, oscillators: new Set() };
    printerSound = sound;

    void context.resume().then(() => {
      if (printerSound !== sound || !isPrintingReceipt) return;
      const startAt = context.currentTime + 0.02;
      const endAt = startAt + durationMs / 1000;
      for (let time = startAt, pulse = 0; time < endAt; time += 0.19, pulse += 1) {
        const oscillator = context.createOscillator();
        const envelope = context.createGain();
        oscillator.type = 'square';
        oscillator.frequency.value = pulse % 3 === 0 ? 980 : 1220;
        envelope.gain.setValueAtTime(0.0001, time);
        envelope.gain.exponentialRampToValueAtTime(0.16, time + 0.008);
        envelope.gain.exponentialRampToValueAtTime(0.0001, time + 0.065);
        oscillator.connect(envelope);
        envelope.connect(masterGain);
        oscillator.onended = () => sound.oscillators.delete(oscillator);
        sound.oscillators.add(oscillator);
        oscillator.start(time);
        oscillator.stop(time + 0.07);
      }
    }).catch(() => {
      if (printerSound === sound) {
        stopPrinterSound();
        updatePrinterMuteButton(true);
      }
    });
  } catch {
    updatePrinterMuteButton(true);
  }
}

function stopPrinterSound() {
  const sound = printerSound;
  printerSound = null;
  if (!sound) return;

  sound.oscillators.forEach((oscillator) => {
    try {
      oscillator.stop();
    } catch (error) {
      if (error.name !== 'InvalidStateError') throw error;
    }
  });
  sound.oscillators.clear();
  void sound.context.close().catch((error) => {
    console.warn('Unable to close printer audio context:', error);
  });
}

function updatePrinterMuteButton(unavailable) {
  const button = els.printerMuteButton;
  if (!button) return;
  button.disabled = unavailable;
  button.textContent = unavailable
    ? 'Sound unavailable'
    : printerSoundMuted
      ? 'Unmute sound'
      : 'Mute sound';
  button.setAttribute('aria-pressed', String(printerSoundMuted));
}

function togglePrinterMute() {
  if (!printerSound) return;
  printerSoundMuted = !printerSoundMuted;
  const { context, masterGain } = printerSound;
  masterGain.gain.setTargetAtTime(printerSoundMuted ? 0 : 0.045, context.currentTime, 0.015);
  updatePrinterMuteButton(false);
}

// ---------------------------------------------------------------------------
// Print Receipt
// ---------------------------------------------------------------------------
function printReceipt() {
  const lastOrder = getLastOrder();
  if (!lastOrder) {
    showToast('No order to print.');
    return;
  }

  window.print();
}

function closeReceipt() {
  navigateTo('final-instruction');
}

// ---------------------------------------------------------------------------
// Instruction Screen
// ---------------------------------------------------------------------------
function renderInstruction() {
  const lastOrder = getLastOrder();
  if (!lastOrder) {
    navigateTo('welcome');
    return;
  }
  document.getElementById('instructionOrderNumber').textContent =
  lastOrder.display_order_number ?? lastOrder.order_number;
}

function getStoredOrderAttempt() {
  try {
    return orderService.getStoredAttempt();
  } catch (error) {
    if (!orderStorageWarningShown) {
      showToast(error.message || 'Order retry protection is unavailable.');
      orderStorageWarningShown = true;
    }
    return {
      state: 'unavailable',
      error: error.message || 'Order retry protection is unavailable. No order may be submitted.',
    };
  }
}

function isCrossTabBlocked() {
  return !crossTabCoordination.available || crossTabCoordination.blocked;
}

function isOrderAttemptLocked() {
  return isCrossTabBlocked()
    || ['pending', 'conflict', 'unavailable'].includes(getStoredOrderAttempt()?.state);
}

function resetForSynchronizedSession(sessionId, startedInAnotherTab) {
  state.cart = [];
  state.activeCategory = null;
  els.paymentSelected = null;
  crossTabCoordination.sessionId = sessionId;
  crossTabCoordination.blocked = false;
  crossTabCoordination.message = startedInAnotherTab
    ? 'A new customer session was started in another tab. This tab has been reset and is ready to use.'
    : '';
  document.querySelectorAll('.payment-option').forEach((option) => {
    option.classList.remove('selected');
    const radio = option.querySelector('input[type="radio"]');
    radio.checked = false;
  });
}

function handleCrossTabUpdate(change = {}) {
  try {
    orderService.verifyCrossTabCoordination();
    const shared = orderService.getSharedState();
    const sessionChanged = crossTabCoordination.initialized
      && shared.sessionId !== crossTabCoordination.sessionId;

    if (sessionChanged) {
      if (shared.attempt && ['pending', 'conflict'].includes(shared.attempt.state)) {
        throw new Error('A new customer session cannot replace an unresolved order attempt.');
      }
      resetForSynchronizedSession(shared.sessionId, !change.local);
    }

    crossTabCoordination.available = true;
    crossTabCoordination.initialized = true;
    crossTabCoordination.tabId = shared.tabId;
    crossTabCoordination.sessionId = shared.sessionId;
    const attempt = shared.attempt;
    const attemptBelongsToAnotherTab = attempt?.ownerTabId !== shared.tabId;
    if (
      attempt
      && attemptBelongsToAnotherTab
      && ['pending', 'conflict', 'confirmed'].includes(attempt.state)
    ) {
      crossTabCoordination.blocked = true;
      crossTabCoordination.message = attempt.state === 'confirmed'
        ? 'This order was completed in another tab. This tab is locked until a new customer session is started.'
        : 'An order is currently being processed in another tab. Cart changes and order submission are disabled until its status is known.';
    } else if (attemptBelongsToAnotherTab && attempt?.state === 'rejected') {
      crossTabCoordination.blocked = false;
      crossTabCoordination.message =
        'The order was rejected in another tab, so no order was confirmed. Review the current cart before continuing.';
    } else if (attempt && !attemptBelongsToAnotherTab) {
      crossTabCoordination.blocked = false;
      crossTabCoordination.message = '';
    } else if (!crossTabCoordination.blocked || sessionChanged) {
      crossTabCoordination.blocked = false;
      if (!sessionChanged) crossTabCoordination.message = '';
    }

    if (productsLoaded) renderMenu();
    updateCartUI();
    updateCrossTabControls();
  } catch (error) {
    crossTabCoordination.available = false;
    crossTabCoordination.blocked = true;
    crossTabCoordination.message =
      `${error.message || 'Cross-tab order coordination is unavailable.'} Order submission is blocked for safety.`;
    updateCrossTabControls();
  }
}

function updateCrossTabControls() {
  const notice = document.getElementById('crossTabNotice');
  if (!notice) return;
  notice.hidden = !crossTabCoordination.message;
  document.getElementById('crossTabNoticeText').textContent = crossTabCoordination.message;
  const blocked = isCrossTabBlocked();
  const attempt = getStoredOrderAttempt();
  const ownPendingAttempt = attempt?.state === 'pending'
    && attempt.ownerTabId === crossTabCoordination.tabId;
  const completedElsewhere = blocked
    && attempt?.state === 'confirmed'
    && attempt.ownerTabId !== crossTabCoordination.tabId;
  const newSessionButton = document.getElementById('btnStartNewSessionFromNotice');
  newSessionButton.hidden = !completedElsewhere;
  newSessionButton.disabled = !crossTabCoordination.available;
  document.querySelectorAll('.payment-option input[type="radio"]').forEach((radio) => {
    radio.disabled = blocked || Boolean(attempt && attempt.state === 'pending');
  });
  const confirmButton = document.getElementById('btnConfirmPayment');
  if (confirmButton) {
    confirmButton.disabled = blocked || (attempt?.state === 'pending' && !ownPendingAttempt)
      || (attempt?.state === 'conflict') || isSubmittingOrder
      || state.cart.length === 0 || !els.paymentSelected;
  }
  const newOrderButton = document.getElementById('btnStartNewOrder');
  const canSafelyStartNewSession = !attempt
    || ['confirmed', 'rejected'].includes(attempt.state);
  if (newOrderButton) {
    newOrderButton.disabled = !crossTabCoordination.available
      || (blocked && !canSafelyStartNewSession);
  }
  document.getElementById('barkadaPizzaOne').disabled = blocked;
  document.getElementById('barkadaPizzaTwo').disabled = blocked;
  document.getElementById('btnAddBarkadaCombo').disabled =
    blocked || document.getElementById('barkadaPizzaOne').value === ''
    || document.getElementById('barkadaPizzaTwo').value === '';
}

function getLastOrder() {
  if (currentSavedOrder) return currentSavedOrder;
  const attempt = getStoredOrderAttempt();
  if (attempt?.state === 'confirmed') {
    currentSavedOrder = attempt.order;
    return currentSavedOrder;
  }
  try {
    return JSON.parse(sessionStorage.getItem('dmf_last_order') || 'null');
  } catch (error) {
    console.warn('Unable to read the legacy session order cache:', error);
    return null;
  }
}

function restoreCartFromAttempt(attempt) {
  state.cart = attempt.payload.items.map((item) => {
    const product = allMenuProducts().find((candidate) => candidate.id === item.product_id);
    if (!product) {
      throw new Error('A product in the saved order is no longer available in the menu. Contact the cashier before retrying.');
    }

    if (item.selected_pizza_ids) {
      const combo = allMenuProducts().find((candidate) => (
        candidate.id === item.product_id && isBarkadaCombo(candidate)
      ));
      const selectedPizzas = item.selected_pizza_ids.map((id) => (
        allMenuProducts().find((candidate) => candidate.id === id && candidate.variation === 'Whole')
      ));
      if (!combo || selectedPizzas.some((pizza) => !pizza)) {
        throw new Error('The saved combo details could not be restored. Contact the cashier before retrying.');
      }
      const variation = `Pizzas: ${selectedPizzas.map((pizza) => pizza.name).join(' + ')}`;
      return {
        id: cartItemId(combo.name, variation),
        product_id: combo.id,
        selected_pizza_ids: item.selected_pizza_ids,
        name: combo.name,
        variation,
        quantity: item.quantity,
        unitPrice: combo.unitPriceCents / 100,
        unitPriceCents: combo.unitPriceCents,
      };
    }
    return {
      id: cartItemId(product.name, product.variation),
      product_id: product.id,
      name: product.name,
      variation: product.variation,
      quantity: item.quantity,
      unitPrice: product.unitPriceCents / 100,
      unitPriceCents: product.unitPriceCents,
    };
  });
}

function restoreOrderAttempt() {
  const attempt = getStoredOrderAttempt();
  if (!attempt) return;
  if (attempt.ownerTabId !== crossTabCoordination.tabId) {
    handleCrossTabUpdate();
    return;
  }

  if (attempt.state === 'confirmed') {
    currentSavedOrder = attempt.order;
    state.orderType = attempt.payload.order_type;
    navigateTo('confirmation');
    return;
  }
  if (!productsLoaded) {
    showToast('A previous order attempt needs resolution, but the menu could not be loaded. Do not start a new order.');
    return;
  }

  try {
    state.orderType = attempt.payload.order_type;
    els.paymentSelected = attempt.payload.payment_method;
    restoreCartFromAttempt(attempt);
    updateCartUI();
    navigateTo('payment');
    const radio = document.querySelector(
      `input[name="payment_method"][value="${CSS.escape(attempt.payload.payment_method)}"]`,
    );
    if (radio) {
      radio.checked = true;
      radio.closest('.payment-option').classList.add('selected');
    }
    els.paymentSelected = attempt.payload.payment_method;
    if (attempt.state === 'pending') {
      document.getElementById('orderAttemptNotice').hidden = false;
      document.getElementById('orderAttemptNotice').textContent =
        'A previous submission may have reached the server. Retry this exact order to retrieve its result; do not submit a different order.';
      document.getElementById('btnConfirmPayment').textContent = 'Retry Order Safely';
      document.getElementById('btnConfirmPayment').disabled = false;
    } else if (attempt.state === 'rejected') {
      document.getElementById('orderAttemptNotice').hidden = false;
      document.getElementById('orderAttemptNotice').textContent =
        attempt.error || 'The server rejected this order. Review it before retrying.';
      document.getElementById('btnConfirmPayment').textContent = 'Try Again';
      document.getElementById('btnConfirmPayment').disabled = false;
    }
  } catch (error) {
    showToast(error.message || 'The saved order could not be restored. Contact the cashier.');
  }
}

// ---------------------------------------------------------------------------
// Start New Order
// ---------------------------------------------------------------------------
async function startNewOrder() {
  try {
    await orderService.startNewSession();
  } catch (error) {
    showToast(error.message || 'Unable to safely start a new order.');
    handleCrossTabUpdate();
    return;
  }
  currentSavedOrder = null;
  state.cart = [];
  state.orderType = null;
  state.activeCategory = null;
  els.paymentSelected = null;
  els.menuSearchInput.value = '';
  els.confirmationOrderNumber.textContent = '';
  document.getElementById('confirmationDetails').replaceChildren();
  els.instructionOrderNumber.textContent = '';
  els.receiptContent.replaceChildren();
  els.receiptPreviewContent.replaceChildren();
  updateCartUI();
  try {
    sessionStorage.removeItem('dmf_last_order');
  } catch (storageError) {
    console.warn('Unable to clear the legacy session order cache:', storageError);
  }
  navigateTo('welcome');
}

// ---------------------------------------------------------------------------
// Order Type Selection
// ---------------------------------------------------------------------------
function selectOrderType(type) {
  state.orderType = type;
  navigateTo('menu');
}

function changeOrderType() {
  if (getCartTotals().itemCount > 0) {
    showToast('Please complete or clear your cart before changing order type.');
    return;
  }
  state.orderType = null;
  navigateTo('welcome');
}

// ---------------------------------------------------------------------------
// Toast Notifications
// ---------------------------------------------------------------------------
function showToast(message) {
  let toast = document.getElementById('toast');
  if (!toast) {
    toast = document.createElement('div');
    toast.id = 'toast';
    toast.style.cssText = `
      position:fixed; bottom:24px; left:50%; transform:translateX(-50%);
      background:var(--ink); color:#ffffff; padding:12px 24px;
      border-radius:30px; font-size:0.95rem; font-weight:700;
      z-index:1000; opacity:0; pointer-events:none;
      transition:opacity 0.3s ease; box-shadow:var(--shadow);
    `;
    document.body.appendChild(toast);
  }
  toast.textContent = message;
  toast.style.opacity = '1';
  setTimeout(() => {
    toast.style.opacity = '0';
  }, 2500);
}

// ---------------------------------------------------------------------------
// Utilities
// ---------------------------------------------------------------------------
function escapeHtml(text) {
  if (!text) return '';
  const div = document.createElement('div');
  div.textContent = text;
  return div.innerHTML;
}

function moneyToCents(amount) {
  const value = Number(amount);
  if (!Number.isFinite(value)) {
    throw new Error('A price must be a finite number.');
  }
  const adjusted = value + Math.sign(value) * Number.EPSILON * Math.max(1, Math.abs(value));
  const cents = Math.round(adjusted * 100);
  if (!Number.isSafeInteger(cents)) {
    throw new Error('A price exceeds the supported amount.');
  }
  return cents;
}

function formatCents(cents) {
  return (cents / 100).toFixed(2);
}

function formatDateTime(isoString) {
  const d = new Date(isoString);
  return d.toLocaleString('en-PH', {
    weekday: 'short', month: 'short', day: 'numeric',
    year: 'numeric', hour: '2-digit', minute: '2-digit',
    timeZone: 'Asia/Manila',
  });
}

// ---------------------------------------------------------------------------
// Initialization
// ---------------------------------------------------------------------------
function init() {
  initDOM();

  document.getElementById('btnDineIn')?.addEventListener('click', () => selectOrderType('DINE_IN'));
  document.getElementById('btnTakeOut')?.addEventListener('click', () => selectOrderType('TAKE_OUT'));
  els.menuSearchInput.addEventListener('input', renderMenu);
  els.clearMenuSearch.addEventListener('click', () => {
    els.menuSearchInput.value = '';
    renderMenu();
    els.menuSearchInput.focus();
  });
  document.getElementById('barkadaPizzaOne')?.addEventListener('change', updateBarkadaSelection);
  document.getElementById('barkadaPizzaTwo')?.addEventListener('change', updateBarkadaSelection);
  document.getElementById('btnAddBarkadaCombo')?.addEventListener('click', addBarkadaComboToCart);
  document.getElementById('btnCancelBarkadaCombo')?.addEventListener('click', closeBarkadaModal);
  document.getElementById('barkadaModal')?.addEventListener('click', (event) => {
    if (event.target === event.currentTarget) closeBarkadaModal();
  });
  els.cartItems.addEventListener('click', (event) => {
    if (!(event.target instanceof Element)) return;
    const button = event.target.closest('button[data-cart-action]');
    if (!button || !els.cartItems.contains(button)) return;
    const { cartAction, cartId } = button.dataset;
    if (cartAction === 'increase') increaseQty(cartId);
    else if (cartAction === 'decrease') decreaseQty(cartId);
    else if (cartAction === 'remove') removeFromCart(cartId);
  });
  document.querySelector('.payment-options')?.addEventListener('change', (event) => {
    if (!(event.target instanceof HTMLInputElement) || !event.target.matches('input[type="radio"]')) return;
    if (isOrderAttemptLocked()) {
      event.target.checked = false;
      showToast('Retry the unresolved order before changing its payment method.');
      return;
    }
    const selectedOption = event.target.closest('.payment-option');
    if (!selectedOption) return;
    document.querySelectorAll('.payment-option').forEach((option) => {
      option.classList.toggle('selected', option === selectedOption);
    });
    els.paymentSelected = event.target.value;
    document.getElementById('btnConfirmPayment').disabled =
      isCrossTabBlocked() || state.cart.length === 0;
  });
  document.addEventListener('keydown', (event) => {
    trapReceiptModalFocus(event);
    if (event.key === 'Escape') {
      if (isPrintingReceipt) {
        cancelReceiptAnimation();
      } else if (document.getElementById('barkadaModal').classList.contains('active')) {
        closeBarkadaModal();
      }
    }
  });
  document.addEventListener('focusin', (event) => {
    if (isPrintingReceipt && !els.receiptContainer.contains(event.target)) {
      els.cancelPrintingButton.focus();
    }
  });
  els.productGrid.addEventListener('click', (event) => {
    if (!(event.target instanceof Element)) return;
    const card = event.target.closest('.product-card');
    if (!card || !els.productGrid.contains(card)) return;

    card.classList.add('is-pressed');
    window.setTimeout(() => card.classList.remove('is-pressed'), 140);
  });
  document.getElementById('btnChangeOrderType')?.addEventListener('click', changeOrderType);
  document.getElementById('btnHeaderCart')?.addEventListener('click', () => navigateTo('cart'));
  document.getElementById('btnViewOrder')?.addEventListener('click', () => navigateTo('cart'));
  document.getElementById('btnKeepOrdering')?.addEventListener('click', () => navigateTo('menu'));
  document.getElementById('btnProceedPayment')?.addEventListener('click', () => navigateTo('payment'));
  document.getElementById('btnConfirmPayment')?.addEventListener('click', createOrder);
  document.getElementById('btnBackToOrder')?.addEventListener('click', () => navigateTo('cart'));
  document.getElementById('btnNewOrderConfirmation')?.addEventListener('click', () => navigateTo('printing'));
  document.getElementById('btnCancelPrinting')?.addEventListener('click', cancelReceiptAnimation);
  els.printerMuteButton?.addEventListener('click', togglePrinterMute);
  document.getElementById('btnPrintReceipt')?.addEventListener('click', printReceipt);
  document.getElementById('btnCloseReceipt')?.addEventListener('click', closeReceipt);
  document.getElementById('btnStartNewOrder')?.addEventListener('click', startNewOrder);
  document.getElementById('btnStartNewSessionFromNotice')?.addEventListener('click', startNewOrder);

  orderService.subscribe((change) => handleCrossTabUpdate(change));
  handleCrossTabUpdate();
  updateCartUI();
  navigateTo('welcome');
  void loadMenuProducts().then(restoreOrderAttempt).catch((error) => {
    showToast(error.message || 'Unable to restore the saved order attempt.');
  });
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', init);
} else {
  init();
}

window.appState = () => state;