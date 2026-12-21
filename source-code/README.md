# Dough Me a Favor — Source Code Guide

This folder contains the sanitized application and backend source for the submission. Install dependencies from the included lockfile when preparing a development environment; node_modules and populated environment files are not part of the source package.

## Applications

- customer-kiosk/ — customer menu browsing, cart, and order submission.
- cashier-pos/ — staff sign-in, order lookup/history, cashier order creation, payment recording, and collection workflow.
- kitchen-view/ — direct-access kitchen board showing PAYMENT, PREPARING, and READY stages. The Kitchen View has no login/PIN screen.
- customer-order-display/ — public read-only order status display.
- backend/ — Express API, staff authentication, PostgreSQL access, migrations, tests, ERPNext catalogue integration, and paid-order export worker.
- assets/ — shared logos and product images.
- docker/ and compose.kong.yaml — Nginx, backend, and Kong runtime configuration.
- kong/ — DB-less declarative Kong route configuration.
- database/ — schema, seed, and isolated staging bootstrap scripts.

## Current application workflow

1. Customer submits an order through the Customer Kiosk.
2. Cashier looks up the order and records a verified Cash or GCash payment.
3. Paid orders appear in Kitchen View and move through PENDING, PREPARING, and READY.
4. Customer Order Display shows public order status only.
5. Cashier confirms physical handoff/collection after the order is READY.

DMF is the source of truth for orders, payments, kitchen preparation, and collection. ERPNext is the source of truth for the item catalogue, selling prices, inventory, and accounting records. HRMS is installed in the separate ERPNext environment.

## Backend setup for isolated development

Use Node.js/npm and a fresh PostgreSQL 18 test database. From this folder:

    cd backend
    npm ci
    npm test

The backend reads its configuration from a local backend/.env file. Create that file from backend/.env.example and enter test-only values locally. Never commit or submit a populated .env file. The full test suite includes three Docker-backed migration integration tests; run the complete suite with the Docker Desktop Linux engine available.

The staging bootstrap is intended only for a fresh disposable database named dmf_test. Apply the scripts in this order:

1. database/schema.sql
2. database/seed.sql
3. database/baseline-staging.sql
4. Run node migrate.js from backend/ to apply migrations 005–012.
5. Run node migrate.js again to verify the migration runner is idempotent.

The baseline script is guarded for the dmf_test database and represents the baseline for migrations 001–004. Do not run it against the live DMF or ERPNext database. Back up and verify the target test database before using any database scripts.

## ERPNext integration

The backend uses authenticated HTTPS REST API calls to ERPNext. The catalogue service verifies the configured integration identity and reads Items and Standard Selling Item Prices. The administrator sync route validates the catalogue before updating DMF product prices.

The paid-order export worker is separate from the catalogue reader. When enabled, payment recording queues eligible new paid orders. The worker creates or finds and submits an ERPNext Sales Invoice configured for POS use (is_pos=1), with payment rows and Update Stock enabled. The queue is unique by payment and the ERPNext dmf_order_number reference is used to prevent duplicate invoice creation on retry. Historical orders are not backfilled. A live paid-order test and matching Stock Ledger Entry check remain necessary to verify actual stock deduction.

Enable the export queue and worker only in an approved, isolated test or authorized deployment by setting both ERPNEXT_POS_INVOICE_EXPORT_ENABLED=true and ERPNEXT_POS_INVOICE_EXPORT_WORKER_ENABLED=true, together with the ERPNext HTTPS/API configuration. Keep the API key and secret in the local backend environment only.

## Deployment boundary

The current deployment uses Laptop 1 as the DMF Core and Kong CE host, Laptop 2 as the ERPNext/HRMS and Cashier workstation, Laptop 3 as the Kitchen workstation, and Laptop 4 as the Customer Order Display workstation. The provided Compose file expects pre-existing host resources and local TLS certificates. It is not a self-contained clean-host installer; follow documentation/Deployment-Instructions.md and use isolated test resources for deployment practice.

## Security reminders

- Do not copy populated .env files, API keys/secrets, session cookies, CSRF tokens, private keys, or TLS private certificates into the submission.
- Do not expose PostgreSQL, MariaDB, or Redis directly to the public internet.
- Do not use production databases for staging bootstrap or automated test runs.
- Do not replay historical paid orders to test the ERPNext export worker.

