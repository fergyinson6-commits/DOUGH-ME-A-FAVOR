# API Dictionary

**Source checked:** source-code/backend/server.js and source-code/backend/auth.js  
**Purpose:** Reference for the routes included in this submission. Confirm exact validation and response fields in the implementation before building another client.

## Public routes

| Method | Endpoint | Purpose | Access |
|---|---|---|---|
| GET | /api/health | Backend health check | Public |
| GET | /api/products | Product/menu data | Public |
| POST | /api/orders | Submit a customer order | Public order flow; validation and idempotency controls apply |
| GET | /api/customer-order-display/orders | Public order numbers and preparation/collection state | Public, read-only |
| GET | /api/kitchen/orders | Paid orders grouped for Kitchen View | Public, read-only |

## Staff authentication

| Method | Endpoint | Purpose | Access |
|---|---|---|---|
| POST | /api/auth/login | Sign in an authorized staff account | HTTPS in secure deployments; trusted Origin; rate limited |
| GET | /api/auth/me | Return the current staff session and CSRF token | Valid staff session |
| POST | /api/auth/logout | Revoke the current staff session | Valid staff session and CSRF token |

Staff sessions use the HttpOnly cookie named dmf_staff_session and expire after 8 hours. Protected state-changing requests require the X-CSRF-Token header. The login endpoint applies a rate limit. Never copy session cookies or CSRF tokens into documentation or screenshots.

## Cashier and order-management routes

| Method | Endpoint | Purpose | Access |
|---|---|---|---|
| POST | /api/cashier/orders | Create an order from Cashier POS | ADMIN or CASHIER; trusted Origin and CSRF |
| POST | /api/orders/:orderNumber/payments | Record a payment against an order | ADMIN or CASHIER; trusted Origin and CSRF; idempotency supported |
| PATCH | /api/cashier/orders/:orderNumber/collection | Record customer collection/handoff | ADMIN or CASHIER; trusted Origin and CSRF; eligible paid/READY order |
| GET | /api/cashier/metrics | Cashier metrics | ADMIN or CASHIER |
| GET | /api/orders | Staff order list/history | ADMIN or CASHIER |
| GET | /api/orders/:orderNumber | Staff order detail | ADMIN or CASHIER |
| GET | /api/admin/payment-records/:orderNumber | Payment record details/history | ADMIN |

Payment methods currently supported by the backend are CASH and GCASH. GCash must be verified through the approved business process before the cashier records the order as paid. Collection must only be recorded after the order is paid, READY, and physically handed to the customer.

## Staff administration routes

| Method | Endpoint | Purpose | Access |
|---|---|---|---|
| GET | /api/admin/staff | List staff accounts | ADMIN |
| POST | /api/admin/staff | Create a managed staff account | ADMIN; trusted Origin and CSRF |
| PATCH | /api/admin/staff/:staffId | Update a managed staff account | ADMIN; trusted Origin and CSRF |

Managed staff roles are CASHIER and KITCHEN. ADMIN accounts are not created through the managed-staff endpoint.

## Kitchen status route

| Method | Endpoint | Purpose | Access |
|---|---|---|---|
| PATCH | /api/kitchen/orders/:displayOrderDate/:displayOrderNumber/status | Move a paid order one step: PENDING → PREPARING → READY | Deployment-gated KDS write middleware |

The request requires JSON and the header X-KDS-Action: status-transition. The backend accepts only adjacent transitions and changes the preparation status, not payment status. In the current Kong deployment, the write path is restricted by HTTPS, trusted-Origin, and the configured Kong proxy peer. The local KDS staging mode uses a loopback-only guard. Other configurations may use the KITCHEN role and CSRF. These deployment guards are not a substitute for a general multi-device user-authentication system. Kitchen View intentionally has no login/PIN screen.

## ERPNext administrator routes

| Method | Endpoint | Purpose | Access |
|---|---|---|---|
| GET | /api/admin/erpnext/connection | Verify authenticated ERPNext connectivity and integration identity | ADMIN |
| POST | /api/admin/erpnext/sync-products | Validate the ERPNext Item/Standard Selling catalogue and update DMF product prices | ADMIN; HTTPS, trusted Origin, and CSRF |

The ERPNext client uses HTTPS and token authentication from backend environment variables. It verifies the configured integration identity and reads Items and Standard Selling Item Prices. The sync route is an administrative write to DMF product prices after catalogue validation; it is not an automatic scheduled price sync.

## ERPNext paid-order export worker

There is no separate public HTTP endpoint for invoice export. When the ERPNext export feature is enabled, successful payment recording through POST /api/orders/:orderNumber/payments inserts a queue record in the same DMF database transaction. The queue insert is protected by a unique payment reference so a retry does not create another queue row for the same payment.

The background worker runs only when both ERPNEXT_POS_INVOICE_EXPORT_ENABLED=true and ERPNEXT_POS_INVOICE_EXPORT_WORKER_ENABLED=true are set and the ERPNext HTTPS/API configuration is complete. The current worker checks the queue approximately every 5 seconds.

For each eligible new paid order, the worker creates or finds and submits an ERPNext Sales Invoice configured for POS use (is_pos=1), with payment rows, the configured POS Profile and warehouse, and Update Stock enabled. The custom dmf_order_number field links the ERPNext invoice to the DMF order and supports duplicate checks on retry. This is a POS-enabled Sales Invoice doctype; it is not a separate ERPNext POS Invoice doctype. Historical orders are not backfilled or replayed automatically.

A successful export queue result is not, by itself, proof that the stock movement was correct. Verify the matching submitted Sales Invoice and Stock Ledger Entry before claiming end-to-end stock deduction is fully validated. Do not manually create duplicate ERPNext invoices for an order already handled by the worker.

## Common headers and controls

- JSON requests use Content-Type: application/json.
- Protected staff writes use the HttpOnly staff session, trusted Origin checks, and X-CSRF-Token.
- The Kitchen status transition requires X-KDS-Action: status-transition.
- Order/payment idempotency is enforced where implemented; inspect the backend handlers/tests for exact key format and replay behavior.
- ERPNext API credentials remain on the backend host only. Never place credentials in browser code, query strings, screenshots, or submission files.

## Error handling

The backend returns JSON error responses. Clients should check the HTTP status and structured error code/message instead of assuming every response is successful JSON. ERPNext errors include configuration, identity mismatch, timeout, unreachable host, HTTP rejection, invalid response, and export-validation cases.
