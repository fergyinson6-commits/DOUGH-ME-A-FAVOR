"use strict";

const assert = require("node:assert/strict");
const { test } = require("node:test");

const {
  createErpNextService,
  ErpNextServiceError,
  EXPECTED_INTEGRATION_USER,
} = require("./service");

const AS_OF_DATE = "2026-12-16";

const product = {
  id: 1,
  name: "Cheese Pizza (Slice)",
  category: "Pizza",
  erpnext_item_code: "CHEESE-PIZZA-SLICE",
};

const item = {
  name: "CHEESE-PIZZA-SLICE",
  item_name: "Cheese Pizza (Slice)",
  item_group: "Pizza",
  stock_uom: "Nos",
  is_stock_item: 1,
  disabled: 0,
};

const price = {
  name: "price-record-1",
  item_code: "CHEESE-PIZZA-SLICE",
  price_list: "Standard Selling",
  price_list_rate: 59,
  currency: "PHP",
  uom: "Nos",
  selling: 1,
  valid_from: "2026-12-14",
  valid_upto: null,
};

function createService({
  identity = EXPECTED_INTEGRATION_USER,
  items = [item],
  prices = [price],
} = {}) {
  const calls = {
    identity: 0,
    items: 0,
    prices: 0,
  };

  const client = {
    async getLoggedInUser() {
      calls.identity += 1;
      return identity;
    },
    async getItems() {
      calls.items += 1;
      return items;
    },
    async getSellingPrices() {
      calls.prices += 1;
      return prices;
    },
  };

  return {
    calls,
    service: createErpNextService({
      getClient: () => client,
    }),
  };
}

function validate(service, products = [product], asOfDate = AS_OF_DATE) {
  return service.getValidatedCatalog({ products, asOfDate });
}

async function expectInvalidCatalog(promise) {
  await assert.rejects(
    promise,
    (error) => {
      assert.ok(error instanceof ErpNextServiceError);
      assert.equal(error.code, "ERPNEXT_INVALID_CATALOG");
      return true;
    },
  );
}

test("validates matching ERPNext Item and Standard Selling price", async () => {
  const { service, calls } = createService();

  const result = await validate(service);

  assert.deepEqual(result, [{
    productId: 1,
    erpnextItemCode: "CHEESE-PIZZA-SLICE",
    price: 59,
  }]);

  assert.deepEqual(calls, {
    identity: 1,
    items: 1,
    prices: 1,
  });
});

test("rejects an unexpected ERPNext integration identity", async () => {
  const { service, calls } = createService({
    identity: "unexpected@example.test",
  });

  await assert.rejects(
    validate(service),
    (error) => {
      assert.ok(error instanceof ErpNextServiceError);
      assert.equal(error.code, "ERPNEXT_IDENTITY_MISMATCH");
      return true;
    },
  );

  assert.equal(calls.identity, 1);
  assert.equal(calls.items, 0);
  assert.equal(calls.prices, 0);
});

test("rejects a missing ERPNext Item", async () => {
  const { service } = createService({ items: [] });

  await expectInvalidCatalog(validate(service));
});

test("rejects disabled ERPNext Items", async () => {
  const { service } = createService({
    items: [{ ...item, disabled: 1 }],
  });

  await expectInvalidCatalog(validate(service));
});

test("rejects product name or category mismatches", async () => {
  const wrongName = createService({
    items: [{ ...item, item_name: "Different Product" }],
  });

  await expectInvalidCatalog(validate(wrongName.service));

  const wrongCategory = createService({
    items: [{ ...item, item_group: "Different Category" }],
  });

  await expectInvalidCatalog(validate(wrongCategory.service));
});

test("rejects missing Standard Selling prices", async () => {
  const { service } = createService({ prices: [] });

  await expectInvalidCatalog(validate(service));
});

test("rejects duplicate ERPNext Item Codes", async () => {
  const { service } = createService({
    items: [item, { ...item }],
  });

  await expectInvalidCatalog(validate(service));
});

test("rejects duplicate selling price records", async () => {
  const { service } = createService({
    prices: [price, { ...price, name: "price-record-2" }],
  });

  await expectInvalidCatalog(validate(service));
});

test("rejects non-Standard Selling prices", async () => {
  const { service } = createService({
    prices: [{ ...price, price_list: "Buying" }],
  });

  await expectInvalidCatalog(validate(service));
});

test("rejects incorrect currency or UOM", async () => {
  const wrongCurrency = createService({
    prices: [{ ...price, currency: "USD" }],
  });

  await expectInvalidCatalog(validate(wrongCurrency.service));

  const wrongUom = createService({
    prices: [{ ...price, uom: "Kg" }],
  });

  await expectInvalidCatalog(validate(wrongUom.service));
});

test("rejects invalid or negative selling prices", async () => {
  for (const invalidPrice of [-1, "invalid", Infinity, NaN]) {
    const { service } = createService({
      prices: [{ ...price, price_list_rate: invalidPrice }],
    });

    await expectInvalidCatalog(validate(service));
  }
});

test("rejects future-dated selling prices", async () => {
  const { service } = createService({
    prices: [{ ...price, valid_from: "2026-12-17" }],
  });

  await expectInvalidCatalog(validate(service));
});

test("rejects expired selling prices", async () => {
  const { service } = createService({
    prices: [{ ...price, valid_upto: "2026-12-15" }],
  });

  await expectInvalidCatalog(validate(service));
});

test("rejects invalid synchronization date", async () => {
  const { service } = createService();

  await expectInvalidCatalog(
    validate(service, [product], "invalid-date"),
  );
});

test("rejects duplicate local ERPNext mappings", async () => {
  const { service } = createService();

  const duplicateProducts = [
    product,
    {
      ...product,
      id: 2,
      name: "Another Product",
    },
  ];

  await expectInvalidCatalog(
    validate(service, duplicateProducts),
  );
});