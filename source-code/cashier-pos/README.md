# Dough Me A Favor Cashier POS

The Cashier POS is an authenticated staff console for cashier-assisted orders,
customer order lookup, verified payment recording, order history, and
administrator-only staff management.

## Sections

- **New Order:** Build cashier-assisted orders from the live product catalog.
  The F2 shortcut submits the order while this screen is active.
- **Order Lookup:** Search by public order number and review pending orders.
- **Payment Status:** Review the selected order and record its payment after
  confirmation.
- **Order History:** Search and filter backend orders; open an order to view
  its verified payment records.
- **Staff Management:** ADMIN-only tools to list, create, and manage staff
  accounts. CASHIER accounts do not see this screen.

## Run locally

From the project root:

```powershell
python -m http.server 8000
```

Open `http://localhost:8000/cashier-pos/` in a browser. Serving over HTTP is
needed for JavaScript ES modules. The default API URL is
`http://localhost:3000`; set `window.DMF_API_BASE_URL` before loading the POS
when the backend uses another host.

## Authentication and API

The POS uses the backend's HTTP-only staff session, CSRF protection, and
role-protected endpoints. It does not store staff credentials or treat browser
state as authorization. See
[backend/AUTHENTICATION.md](../backend/AUTHENTICATION.md) for backend setup.

Cashier-assisted orders use `POST /api/cashier/orders` with an idempotency key.
Product availability and prices come from the backend; the frontend does not
submit calculated prices.

Order summaries are loaded from `GET /api/orders`. The order detail endpoint
uses the unique internal order number; the POS resolves the public daily
display number against the loaded orders and asks the operator to distinguish
matching numbers from different dates. Opening an order loads its payment
history through the existing detail endpoint.

Cash and GCash payments require the existing review and confirmation flow.
GCash requires manual verification through the authorized account; a reference
number or screenshot alone does not confirm receipt. Payment recording does
not add VAT or service fees to the server-provided order total.
