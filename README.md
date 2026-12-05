# Dough Me a Favor

Dough Me a Favor is a browser-based ordering and operations project for a
food-service business. It currently contains a Customer Kiosk, an authenticated
Cashier POS, a read-only Kitchen View, an Express API, and PostgreSQL schema and
migration files.

## Applications

### Customer Kiosk

The Customer Kiosk is the root [`index.html`](index.html) page, with its
JavaScript, styles, and shared media in [`assets/`](assets/). It loads products
from the backend and submits customer orders.

### Cashier POS

The staff-facing Cashier POS is in [`cashier-pos/`](cashier-pos/). It supports
staff sign-in, order lookup and creation, payment recording, order history, and
administrator-only staff management. Cashier API operations require the
appropriate staff authorization; GCash payments require manual verification.
See [`cashier-pos/README.md`](cashier-pos/README.md) for its existing guide.

### Kitchen View

The Kitchen View is in [`kitchen-view/`](kitchen-view/). It displays paid,
current-business-date orders in PAYMENT, PREPARING, and READY columns and
refreshes the order feed periodically.

**Kitchen View is currently read-only.** It does not update order or preparation
statuses. No kitchen status-transition endpoint is currently implemented.

## Repository layout

| Path | Purpose |
| --- | --- |
| [`index.html`](index.html) | Customer Kiosk page |
| [`assets/`](assets/) | Kiosk JavaScript, styles, logos, and product media |
| [`backend/server.js`](backend/server.js) | Express API routes and handlers |
| [`backend/auth.js`](backend/auth.js) | Staff authentication and authorization |
| [`backend/db.js`](backend/db.js) | PostgreSQL connection configuration |
| [`backend/migrations/`](backend/migrations/) | Numbered database migrations |
| [`backend/tests/`](backend/tests/) | Backend automated tests |
| [`cashier-pos/`](cashier-pos/) | Cashier application and its tests |
| [`kitchen-view/`](kitchen-view/) | Kitchen display application |
| [`database/schema.sql`](database/schema.sql) | PostgreSQL schema definition |
| [`database/seed.sql`](database/seed.sql) | Database seed data |
| [`database/compose.yaml`](database/compose.yaml) | Local PostgreSQL Compose configuration |
| [`database/compose.staging.yaml`](database/compose.staging.yaml) | Separate staging/test PostgreSQL configuration |

The root [`Dough Me a Favor – Menu.html`](Dough%20Me%20a%20Favor%20%E2%80%93%20Menu.html)
is a standalone static menu. [`updated code.php`](updated%20code.php) is a
separate PHP prototype and is not part of the current Kiosk entry point.

## Backend and database architecture

The backend is an Express application in `backend/`, using the `pg` package to
connect to PostgreSQL. It provides product and order APIs, cashier payment and
order operations, staff administration, and the Kitchen read-only order feed.

The main data model includes products, orders, order items, payments, staff
users, and staff sessions. The migration runner in
[`backend/migrate.js`](backend/migrate.js) applies numbered SQL files from
`backend/migrations/` and records migration history in
`public.schema_migrations`.

The repository currently has six migrations:

1. Shared order and payment fields
2. Order idempotency keys
3. Staff authentication
4. Payment recording
5. Daily public display order numbers
6. Cashier order attribution

The main Compose file describes a local PostgreSQL database on
`127.0.0.1:5432` and requires `DMF_LOCAL_DB_PASSWORD`. The separate staging/test
configuration uses `127.0.0.1:5433` and requires
`DMF_STAGING_DB_PASSWORD`.

## Current implementation status

### Implemented

- Customer product browsing and order submission.
- Cashier staff authentication, order lookup and creation, payment recording,
  order history, and administrator staff management.
- Public, read-only Kitchen order retrieval for paid orders, grouped by the
  existing `PENDING`, `PREPARING`, and `READY` statuses.
- Daily public order numbering using the Asia/Manila business date.
- PostgreSQL schema, seed data, migration runner, and migrations `001`–`006`.

### Not implemented

- Customer-facing order tracking.
- Kitchen status updates or preparation-status transitions.
- Kong API Gateway integration.
- Central server or central PostgreSQL deployment.
- ERPNext integration.
- HRMS integration.

These are future plans, not current project capabilities.

## Local development

The following describes the current local configuration; it does not
initialize a database.

### Backend

The backend package defines `start`, `dev`, `migrate`, and `test` scripts. From
the `backend/` directory, install dependencies and start the API:

```powershell
cd backend
npm ci
npm start
```

By default, the API listens on `127.0.0.1:3000`. The backend reads its local
configuration from `backend/.env` when started from that directory. The
connection variable names are `DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_USER`, and
`DB_PASSWORD`; do not put their values in this README.

### Browser applications

The existing Cashier guide documents serving the static pages over HTTP from
the project root. From the project root:

```powershell
python -m http.server 8000
```

Open the relevant page in a browser:

- Customer Kiosk: `http://localhost:8000/`
- Cashier POS: `http://localhost:8000/cashier-pos/`
- Kitchen View: `http://localhost:8000/kitchen-view/`

The frontends currently use local API defaults on port 3000. The backend
defaults to loopback, so these instructions describe same-computer development,
not LAN access.

### Database initialization status

**First-time local database initialization is not yet documented and needs
verification.** The main `database/compose.yaml` does not mount `schema.sql` or
`seed.sql`, while the staging/test Compose file does. Migration `001` alters
existing order, item, and payment tables, so the correct first-run sequence for
the main local database has not been established here. Do not assume that
starting the main Compose service and running migrations alone initializes a
working database.

The migration command exists, but the intended local schema/bootstrap order
must be verified before it is documented as a first-time setup step.

## Security reminders

- Keep passwords, tokens, and database connection values in local environment
  configuration. Never commit `.env` files or copy their contents into
  documentation.
- `DMF_LOCAL_DB_PASSWORD` and `DMF_STAGING_DB_PASSWORD` are required for their
  respective Compose configurations; neither has a default password.
- Review `.gitignore` before uploading and do not include database backups,
  dependencies, or editor-local files.

## Future architecture

The following items are planned and are not implemented in the current
applications or backend:

- Customer Order Tracking
- Kong API Gateway
- Central server architecture and central PostgreSQL
- ERPNext integration
- HRMS integration
