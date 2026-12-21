# System Manual

## List of Members

| No. | Name | Assigned Component / Responsibility |
|---:|---|---|
| 1 | Christopher Reyes | ERPNext + HRMS |
| 2 | Maila Aguilar | Kong CE API Gateway |
| 3 | Fergy Inson | Customer Kiosk |
| 4 | Kate Escaros | Cashier POS |
| 5 | Stephanie Alboleras | Kitchen Display System (KDS) |
| 6 | Crisha Antibagos | Order Status Display |
| 7 | Sarah Jane Olivar | Integration / QA / Documentation |

## Current deployment note
Laptop 1 hosts Kong CE, Nginx, the DMF backend, PostgreSQL, and serves the frontend routes. Laptop 2 hosts ERPNext/HRMS and is the Cashier POS workstation. Laptop 3 is the Kitchen View workstation and Laptop 4 hosts the Customer Order Display. The Cashier, Kitchen View, and Customer Order Display clients connect to Kong CE on Laptop 1 over private HTTPS.

## 1. Customer Kiosk
1. Open the Customer Kiosk URL supplied by the system administrator.
2. Select the order type (Dine In or Take Out).
3. Browse/search the menu and add items to the cart.
4. Review quantities and order total.
5. Submit the order and keep the order reference shown by the system.
6. Proceed to the cashier for payment. Do not submit repeated orders while an order submission is still processing.

## 2. Cashier POS
1. On Laptop 2, open Cashier POS and sign in using an authorized staff account.
2. Find the customer's order using the order reference or order history.
3. Confirm the order and amount with the customer.
4. Record the payment method (Cash or GCash where enabled).
5. For GCash, manually verify payment through the approved business process before recording payment as paid.
6. Use order history to review payment and collection state.
7. Mark collection only when the order is paid, READY, and not previously collected.

## 3. Kitchen View
1. On Laptop 3, open Kitchen View directly; it intentionally has no login/PIN.
2. Check the PAYMENT column for paid orders awaiting preparation.
3. Move eligible orders through PREPARING and then READY using the board controls.
4. Do not mark an order READY unless kitchen preparation is complete.
5. The system preserves the PAID payment state while updating kitchen preparation status.
6. Current write safeguards are deployment-specific and are not a general multi-device authorization system.

## 4. Customer Order Display
1. Open the public Customer Order Display on the designated screen.
2. The display shows public order numbers and preparation/collection states only.
3. It refreshes automatically; it does not show customer names or contact details.

## 5. Administrator functions
- Admin-only staff and integration controls must be used only by authorized administrators.
- ERPNext connection check is a read-only connectivity/identity check.
- Product sync is a controlled operation that updates DMF product prices after remote catalogue validation. Review its effect and use only with approval.
- Eligible new paid orders are exported by the backend worker to ERPNext as POS-enabled Sales Invoices (Sales Invoice with is_pos=1). Do not manually create duplicate invoices for those orders.

## 6. ERPNext / HRMS
- ERPNext is the source of truth for Items, selling prices, and inventory.
- HRMS is installed on Laptop 2 ERPNext environment.
- The DMF integration does not automatically provision cashier accounts from HRMS. Eligible new paid orders are exported as POS-enabled Sales Invoices with payment rows and Update Stock enabled for finished-product SKUs. Verify the matching Stock Ledger Entry before claiming the live stock deduction flow is fully validated.
- The export flow uses the ERPNext Sales Invoice doctype configured for POS use (is_pos=1), not a separate POS Invoice doctype. Do not reprocess historical POS Invoices or alter the existing draft POS Closing Entry. A fresh paid test order is still required to verify the invoice and Stock Ledger Entry.

## 7. Security
- Never share passwords, API keys/secrets, tokens, private certificates, or .env files.
- Do not expose PostgreSQL/MariaDB/Redis ports to the internet.
- Keep ERPNext API credentials in backend environment configuration only.
- Use only private HTTPS/Tailscale connectivity for the Laptop 1–Laptop 2 integration.


