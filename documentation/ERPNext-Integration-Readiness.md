# DMF–ERPNext Integration Readiness

**Initial inspection date:** 18 December 2026  
**Implementation update:** 19 December 2026  
**Environment:** DMF Core on Laptop 1 / ERPNext 16 + HRMS on Laptop 2  
**Status:** ERPNext connectivity, catalogue validation, and the new paid-order Sales Invoice export implementation are in place. Backend tests passed and the backend was redeployed. A fresh paid-order test and matching Stock Ledger Entry are still pending to verify live stock deduction.

## 1. Purpose and system ownership

| Area | System of record |
|---|---|
| Products, selling prices, inventory balances | ERPNext |
| Customer orders and order items | DMF |
| Customer payments and payment status | DMF |
| Kitchen preparation and collection status | DMF |
| ERP sales and inventory documents created from eligible new paid DMF orders | ERPNext Sales Invoice with POS payment and Update Stock |

Communication is HTTPS REST API from the DMF backend to ERPNext. The databases must remain separate. No direct database connection between Laptop 1 and Laptop 2 is permitted.

## 2. Network and credentials

- DMF backend reaches ERPNext through the private Tailscale Serve hostname: `https://apex-pc.tail014139.ts.net`.
- ERPNext API ping returned HTTP 200.
- Authenticated API requests from the DMF backend returned HTTP 200.
- ERPNext authenticated identity verified as `dmf.integration@doughmeafavor.local`.
- API key and secret remain in the backend environment. They must never be copied into browser code, logs, screenshots, or source control.
- Laptop 2 ERPNext host port 8080 remains bound to loopback; Tailscale Serve forwards private HTTPS traffic to it.
- Do not enable Tailscale Funnel or public port forwarding.

## 3. Catalog and price validation

- 20 of 20 mapped DMF products matched ERPNext Item records.
- Item code, item name, item group, UOM, enabled state, PHP currency, and Standard Selling price checks passed.
- No Standard Selling price differences were found at the time of inspection.
- ERPNext Item Groups: 11 total; all 20 Items reference valid groups.
- DMF migration 011 adds ERPNext item-code mappings while preserving existing DMF product IDs and order references.
- The existing admin-only `POST /api/admin/erpnext/sync-products` route validates the ERPNext catalog and then updates DMF product prices. It is a write operation against the DMF database and is not an automatic scheduled sync.

## 4. Inventory consistency inspection

Read-only ERPNext API results:

- 20 Bin records, all in `Stores - DMAF`.
- Each inspected Bin reported `actual_qty=20`, `projected_qty=20`, `reserved_qty=0`, and `ordered_qty=0`.
- 20 Stock Ledger Entry records were linked to the same item/warehouse pairs.
- All inspected entries were submitted and not cancelled.
- Each Stock Ledger Entry's `qty_after_transaction` matched its corresponding Bin `actual_qty` (20/20).
- The entries came from stock reconciliation voucher `MAT-RECO-2026-00001`.
- The Stock Ledger Entry `actual_qty=0` is the movement delta for that reconciliation row; `qty_after_transaction=20` is the resulting balance. This is not a discrepancy.

No stock records were changed during this inspection.

## 5. ERPNext accounting/POS configuration findings

- Company: `Dough Me A Favor`; default currency PHP.
- Company default income account: `4101 - Sales - DMAF`.
- Company default receivable account: `1301 - Accounts Receivable - Trade - DMAF`.
- Company default cash account: `1111 - Petty Cash Fund - DMAF`.
- Company default bank account: `1201 - Cash in Bank - Checking Account - DMAF`.
- POS Profile: Dough Me A Favor POS; company Dough Me A Favor; warehouse Stores - DMAF; Standard Selling price list; enabled for POS use.
- Available leaf warehouses include `Finished Goods - DMAF`, `Goods In Transit - DMAF`, `Stores - DMAF`, and `Work In Progress - DMAF`. Existing Bin stock is in `Stores - DMAF`.
- Enabled Mode of Payment mappings include Cash (Cash account: `1111 - Petty Cash Fund - DMAF`) and GCash (Cash account: `GCash Clearing - DMAF`).
- Bank Draft, Cheque, Credit Card, and Wire Transfer did not have account mappings in the inspected configuration. Do not use these for automated posting until configured and verified.
- The `Philippines Tax - DMAF` Sales Taxes and Charges Template is enabled, but is not marked default. It contains a 12% VAT row on net total, with VAT excluded from the print rate and paid amount.
- The Item Tax Template with the same name is enabled. A follow-up metadata query failed because the inspected Item schema did not expose the requested child-table field; therefore per-item tax assignment is **not conclusively verified** by this inspection.
- The integration account has the dedicated DMF POS Invoice Submitter role for Sales Invoice create/read/write/submit operations; cancellation is not permitted by that custom role. The dedicated price-reader role remains separate.
- The `DMF Integration` role was not assigned to the integration account. Do not assign it: it includes broad POS Invoice write/create/submit permissions.

The 18 December read-only inspection did not create or modify ERPNext sales or stock documents. Subsequent implementation configured the Dough Me A Favor POS Profile and added the Sales Invoice custom order-reference field and submitter permission. No new test Sales Invoice or Stock Ledger Entry has yet been verified.

## 6. Current DMF payment and ERPNext integration code

- Cashier payment recording remains the source of truth for whether a DMF order is PAID.
- The ERPNext export worker is enabled in the deployed backend.
- Eligible new paid orders are exported as ERPNext Sales Invoices, not new POS Invoice documents.
- The invoice payload uses POS mode, POS Profile, payment rows, the configured Stores - DMAF warehouse, and Update Stock for sold finished-product SKUs.
- The custom dmf_order_number field links the Sales Invoice to the original DMF order and supports idempotent retry handling.
- Existing historical POS Invoices are retained and are not automatically reprocessed or converted.
- The existing draft POS Closing Entry remains a draft and is not part of the new export workflow.
- The implementation does not deduct ingredients or raw materials; only the finished-product SKUs represented on the sales lines are included.
- No fresh live paid-order test has yet confirmed that ERPNext accepted the new Sales Invoice and generated the corresponding Stock Ledger Entry.

## 7. Tax, stock, and posting verification controls

- Confirm the correct tax treatment and final invoice totals before production use.
- Confirm that each sold finished-product SKU is a stock Item and that the selected warehouse has sufficient stock.
- Verify the company inventory-account and warehouse accounting configuration before submitting a live stock-updating Sales Invoice.
- The configured POS Profile is Dough Me A Favor POS and the selected warehouse is Stores - DMAF.
- The export payload is intended to use Update Stock and POS payment rows; a live test must confirm the resulting Sales Invoice and Stock Ledger Entry.
- Ingredient, recipe, BOM, and raw-material deductions are outside the current implementation.
- Do not backfill or re-export historical orders. Test only a new eligible paid order with user confirmation.

## 8. Verification sequence

1. Create one new Cashier order using a finished product with sufficient available stock.
2. Record the actual customer payment in Cashier POS; do not fabricate a paid status.
3. Confirm a new export queue record reaches SUCCEEDED.
4. Find the Sales Invoice by dmf_order_number and verify it is submitted, marked as POS, has Update Stock enabled, uses Stores - DMAF, and has payment rows matching the actual total.
5. Find the Stock Ledger Entry linked to that Sales Invoice and confirm the correct finished-product quantity deduction.
6. If any check fails, stop further test orders and investigate the export or ERPNext validation error.
7. Leave the three historical POS Invoices and the existing draft POS Closing Entry unchanged.

## 9. Backend test result captured during this inspection

Command: `npm test` in the DMF backend directory.

- Historical result on 2026-12-19: 183 tests passed, 0 failed; raw console output was not archived separately.
- The earlier Kong port-binding expectation mismatch was resolved and the full suite was rerun successfully.
- Historical evidence: BACKEND-TEST-001 recorded 149 passed / 0 failed on 18 December. The 21 December submission-package check passed 169 non-Docker tests; the TAP output is archived at `deployment-evidence/api-tests/BACKEND-TEST-002_169-PASS-0-FAIL_NON-DOCKER_2026-12-21.txt`. Three Docker-dependent migration tests could not run because the Docker Desktop Linux engine was unavailable on the audit machine.
- Separate clean-install database bootstrap validation also passed on a fresh disposable PostgreSQL 18 instance; see `deployment-evidence/database-tests/DB-BOOTSTRAP-002_Clean-PostgreSQL18-Verified-Baseline_2026-12-18.txt`.
- The backend container was rebuilt and redeployed on Laptop 1; its health check returned HTTP 200 and the ERPNext export worker flag was enabled. These checks do not replace the pending live paid-order and Stock Ledger Entry verification.

No production order, payment, inventory, or ERPNext accounting document was created by these validation runs.

## 10. Change and data-preservation statement

The implementation and configuration work added the Sales Invoice custom reference field and a dedicated submitter permission, updated the DMF backend export workflow, passed 183 backend tests, and redeployed the backend. No new test Sales Invoice or Stock Ledger Entry has yet been verified. Historical POS Invoices and the existing draft POS Closing Entry were left unchanged.


