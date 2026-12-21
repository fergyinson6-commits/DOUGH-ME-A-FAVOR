# ERPNext POS Profile — Preparation Draft

**Project:** Dough Me A Favor  
**Prepared:** 2026-12-18  
**Status:** HISTORICAL PREPARATION DRAFT — SUPERSEDED by the configured Dough Me A Favor POS Profile and the newer Sales Invoice export implementation. Retained as design history; do not use as current setup instructions.

## Integration boundary
Laptop 1 DMF Core communicates with Laptop 2 ERPNext only through private HTTPS REST API over Tailscale. No direct database connection. ERPNext is source of truth for products, selling prices and inventory. DMF is source of truth for customer orders, payments, kitchen status and collection.

## Read-only verified values
| Setting | Verified observation |
|---|---|
| Company | Dough Me A Favor |
| Currency | PHP |
| Warehouse | Stores - DMAF |
| Selling Price List | Standard Selling; enabled; PHP |
| Product prices | 20/20 mapped items have selling Item Price records |
| Cash account | 1111 - Petty Cash Fund - DMAF |
| GCash account | GCash Clearing - DMAF |
| Income account | 4101 - Sales - DMAF (company default) |
| Receivable account | 1301 - Accounts Receivable - Trade - DMAF (company default) |
| Cost Center | Main - DMAF (active leaf) |
| Write-off candidate | 5203 - Write Off - DMAF (exists; requires accounting approval) |
| Existing POS Profiles | None found in read-only inspection |
| Intended payment modes | Cash and GCash only |

## Proposed POS Profile — draft, not saved
| Field | Proposed value | Status |
|---|---|---|
| Profile name | DMF Counter POS | Provisional; owner approval |
| Company | Dough Me A Favor | Verified |
| Warehouse | Stores - DMAF | Verify stock deduction workflow |
| Currency | PHP | Verified |
| Price List | Standard Selling | Verified |
| Payment methods | Cash; GCash | Confirmed requirement |
| Cash account | 1111 - Petty Cash Fund - DMAF | Verified |
| GCash account | GCash Clearing - DMAF | Verified |
| Income account | 4101 - Sales - DMAF | Company default; confirm policy |
| Cost Center | Main - DMAF | Verified |
| Write-off account | 5203 - Write Off - DMAF | Candidate only |
| Write-off limit | Unset | Owner/accountant must define; do not guess |
| Update Stock | ERPNext field default observed as 1 and read-only | Test stock behavior before go-live |
| Tax template | Philippines Tax - DMAF | Do not assign until VAT-inclusive setup validated |
| Default payment | None selected | Confirm whether Cash or GCash |
| POS Profile user | None selected | Confirm intended user and permissions |

## VAT-inclusive requirement and blocker
Business requirement recorded: kiosk and cashier prices are VAT-inclusive and all 20 products are intended to be under the 12% VAT rule.

Read-only inspection of Philippines Tax - DMAF found:
- Charge type: On Net Total
- Account: VAT - DMAF
- Rate: 12%
- included_in_print_rate: 0
- included_in_paid_amount: 0

The existing template is therefore not configured as VAT-inclusive. Do not assign or modify it until VAT registration and tax treatment for all products are verified by the responsible business owner/accountant. This draft does not establish legal tax status.

Illustrative gross price PHP 150.00 at 12%: net PHP 133.93 and VAT PHP 16.07. Actual ERPNext tax flags, rounding and invoice calculation must be tested.

## Historical integration safety rules (superseded by the current Sales Invoice export flow)
1. Only eligible paid DMF orders not previously exported may be considered for ERPNext posting.
2. Support Cash and GCash only; preserve GCash reference/confirmation details where applicable.
3. Implement idempotency and duplicate protection for invoice retries.
4. Keep ERPNEXT_ORDER_SYNC_ENABLED=false until approved and tested.
5. No automatic historical-order backfill; future-only after go-live approval.
6. Avoid double stock deduction. Confirm ERPNext POS Invoice is the single inventory decrement path.
7. No live invoice, payment, stock, tax-template or POS Profile writes during preparation.

## Test plan
| Test | Expected result | Gate |
|---|---|---|
| Standard Selling | All 20 products resolve to PHP prices | Repeat in test |
| Cash invoice | Cash mapped to petty cash | Test site; accounting approval |
| GCash invoice | GCash mapped to clearing; reference retained | Test site; accounting approval |
| VAT-inclusive calculation | Gross stays equal to displayed DMF price; correct net/VAT split | Blocked pending tax approval |
| Stock decrement | Exactly one intended warehouse decrement | Test site |
| Duplicate/retry | No duplicate invoice or stock movement | Must pass |
| API failure/retry | Visible failure; safe retry without duplicate | Must pass |
| Unpaid/already-exported order | Not posted | Must pass |
| Existing data | No existing orders/payments/ERP records altered | Required |

## Decisions required before creation/activation
- Verify VAT registration and accountant-approved treatment for all 20 products.
- Approve inclusive VAT tax-template structure and test ERPNext calculation.
- Confirm write-off account and write-off limit.
- Choose default payment method, if any.
- Approve profile name and user assignment.
- Validate warehouse deduction and POS Invoice/payment workflow in a test site.

## Change log
2026-12-18: Prepared from read-only ERPNext inspection. No ERPNext settings, products, stock, orders, payments or invoices were changed.


## 9. ERPNext schema validation addendum (read-only, 2026-12-18)

The ERPNext DocType schema was inspected without creating or saving any documents:

- POS Profile requires Company, Warehouse, Payments, Currency, Write Off Account, Write Off Cost Center and Write Off Limit. The current DocField metadata shows Write Off Limit is required and has a default of 1. This is a framework default, not a business-approved tolerance; it must be reviewed before creating the profile.
- POS Profile payment child rows use the POS Payment Method table; each row requires a Mode of Payment. The child row also has Default and Allow in Returns flags.
- POS Invoice has a Payments table whose child DocType is Sales Invoice Payment. There is no POS Invoice Payment DocType in this site. Sales Invoice Payment requires Mode of Payment and Amount; it also provides Reference No. The Account field is read-only, so the Mode of Payment account mapping is expected to supply the account.
- POS Invoice requires Company, Currency, Conversion Rate, Selling Price List, Price List Currency, Price List Conversion Rate, Items, Naming Series, Posting Date and Grand Total according to the inspected DocField metadata. ERPNext document validation/calculation must populate computed fields; do not handcraft a submitted invoice payload based only on these field requirements.
- POS Profile has Update Stock default 1 and read-only. POS Invoice itself has a separate Update Stock field default 0. Confirm which value ERPNext applies from the POS Profile to POS Invoice before any stock-affecting test.

**Correction to Section 3:** the draft's “Write-off limit: Unset” means no business-approved limit has been selected. ERPNext's field metadata currently supplies a required default value of 1; do not accept that default without owner/accountant review. The draft is not permission to save it.

No POS Profile, invoice, payment or stock document was created or modified during this schema inspection.

## 10. Additional read-only source validation — 2026-12-18

### POS stock update propagation
- ERPNext POS Invoice `set_pos_fields()` reads the selected POS Profile and copies the profile's `update_stock` value onto the POS Invoice when setting POS fields.
- The POS Invoice client flow then recalculates taxes and totals after missing values are set.
- Operational implication: the integration must not independently decrement ERPNext stock in addition to ERPNext's submitted POS Invoice stock handling. ERPNext should remain the sole stock-decrement authority for exported sales. This still requires a controlled test on an isolated/test site before production activation.

### Tax-inclusive pricing mismatch
- The currently inspected `Philippines Tax - DMAF` Sales Taxes and Charges row has `included_in_print_rate = 0` and `included_in_paid_amount = 0`.
- The DMF kiosk/cashier prices are intended to be VAT-inclusive, but this inspected ERPNext tax row is not currently marked as included in print rate. Do not assume the current ERPNext tax calculation will preserve the DMF gross selling price or produce the expected VAT breakdown.
- Do not change the tax template or enable VAT based only on this technical finding. VAT registration and the correct legal/accounting treatment must first be confirmed by the business owner/accountant. Then verify gross-price preservation, net/VAT split, and rounding in an isolated test.

### Payment validation
- POS Profile validation requires at least one payment method and exactly one default payment method.
- ERPNext checks that each configured Mode of Payment has a default account mapped for the selected company.
- The intended DMF modes remain Cash and GCash only. A draft may propose one default mode, but the business owner must confirm which one should be default before creating the profile.

### Safety status
- Read-only source inspection only. No POS Profile, POS Invoice, tax template, payment mapping, stock balance, or other live ERPNext record was created or modified.
- The draft-era statement that POS Invoice export was disabled is historical and superseded. The current backend exports eligible new paid orders as Sales Invoices. A live paid-order and Stock Ledger Entry verification is still pending.

## 11. Tax calculation and safe-test boundary — 2026-12-18

### ERPNext inclusive-tax calculation source review
- ERPNext `Taxes and Totals` uses `included_in_print_rate` to determine whether a tax is backed out of the item printed rate when deriving the net amount. For an inclusive `On Net Total` tax, the tax fraction is calculated from the net amount.
- ERPNext's own POS Invoice test suite includes an inclusive-tax case with `included_in_print_rate = 1`; it checks that the gross total remains 5,000 while the net total is reduced to 4,385.96 for that test's 14% example. This confirms the relevant ERPNext calculation path exists, but it is not a test of DMF's live company data or current 12% template.
- Illustrative arithmetic only: for a VAT-inclusive gross price of PHP 150.00 at 12%, net = 150 / 1.12 = PHP 133.928571..., VAT = PHP 16.071428...; rounded to two decimals, net PHP 133.93 and VAT PHP 16.07. The exact ERPNext result must be confirmed with an isolated ERPNext test using the actual intended item/tax configuration and rounding settings.

### Test-site availability and safety decision
- Read-only inspection of the ERPNext bench `sites` directory found the production site `doughmeafavor.localhost` and no separate DMF test site.
- The ERPNext POS Invoice test example inserts and saves documents and changes test settings. Therefore, it must not be run against `doughmeafavor.localhost` just to validate the calculation.
- No in-memory ERPNext calculation was represented as a completed ERPNext test. A disposable isolated test site/database must be provisioned before running the calculation and stock/payment behavior tests.
- Until that isolated environment exists, the source review and arithmetic above are evidence only—not production validation or approval to change tax settings.

### Next controlled test requirements
1. Create or provision a separate disposable ERPNext test site/database, isolated from `doughmeafavor.localhost`.
2. Use test-only item, warehouse, tax, and payment setup; do not copy or alter production records.
3. Verify VAT-inclusive gross-price preservation and two-decimal rounding for a PHP 150.00 example at 12%.
4. Verify a submitted test POS Invoice causes exactly one intended stock movement, and a retry/duplicate export cannot cause a second invoice or stock movement.
5. Verify Cash and GCash payment rows, including GCash reference number, and reconcile amounts.
6. Keep `ERPNEXT_ORDER_SYNC_ENABLED=false` until the business owner/accountant validates the tax treatment and the controlled tests pass.

## 12. Isolated test-site provisioning status — 2026-12-18

- Laptop 2 ERPNext containers and MariaDB service were inspected; application services and database container are running.
- No separate `dmf-test.localhost` site was present before provisioning was attempted.
- Site creation was not completed. The provisioning command was blocked by the secure remote-command checks while handling database/admin credentials; a no-password MariaDB root access check was denied. No credential was changed or disclosed in this document.
- No test database, test site, ERPNext app installation, production site configuration, POS Profile, invoice, tax setting, payment mapping, or stock record was created or modified by this attempt.
- Next safe route: provision the disposable site through Laptop 2's local administrator-controlled terminal using the existing protected DB credentials without pasting them into chat or project files. Keep the test site isolated and do not expose it through the public/private production gateway. Then install ERPNext/HRMS as needed and run only test-site calculations and stock/payment tests.
