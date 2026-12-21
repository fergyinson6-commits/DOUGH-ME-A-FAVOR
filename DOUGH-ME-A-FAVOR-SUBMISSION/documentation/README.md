# Dough Me a Favor — Documentation Index

## Project overview

Dough Me a Favor is a browser-based ordering and operations system. The submission includes the Customer Kiosk, Cashier POS, Kitchen View, Customer Order Display, Express API, PostgreSQL schema/migrations, Kong CE gateway configuration, and the separate Laptop 2 ERPNext/HRMS environment.

## Required documents

- API Dictionary — API-Dictionary.md
- System architecture — System-Architecture.md, System-Architecture.mmd, and System-Architecture.svg (current); Dough Me A Favor System Architecture.png is retained as an original reference
- System manual — System-Manual.md
- Deployment instructions — Deployment-Instructions.md
- ERPNext integration status and limitations — ERPNext-Integration-Readiness.md
- HRMS setup and evidence notes — HRMS-Documentation.md
- Evidence review — File-Audit-and-Evidence-Review.md and Submission-Compliance-Audit-2026-12-21.md

## Application modules

- Customer Kiosk — menu browsing, cart, and customer order submission.
- Cashier POS — staff sign-in, order lookup/history, payment recording, and collection workflow.
- Kitchen View — direct-access kitchen board for paid orders; PAYMENT/PREPARING/READY workflow. No Kitchen Staff login/PIN is provided.
- Customer Order Display — public, read-only order status display.
- Backend API — Express + PostgreSQL; staff authentication and role checks protect cashier/admin operations.
- Kong CE — DB-less HTTPS gateway hosted on Laptop 1; routes the four frontend applications and API.
- ERPNext/HRMS — separate Laptop 2 environment. The DMF backend uses authenticated HTTPS REST API for catalogue reads/validation and eligible new paid-order export.

## Data ownership and integration

- DMF owns customer orders, payments, kitchen preparation status, and collection status.
- ERPNext owns the item catalogue, selling prices, inventory, and accounting records.
- HRMS is installed in the separate ERPNext environment; HRMS does not automatically provision DMF cashier accounts.
- DMF-to-ERPNext communication is authenticated HTTPS REST API only. The PostgreSQL and MariaDB databases are not directly connected.
- The ERPNext catalogue service reads Items and Standard Selling Item Prices. The admin sync endpoint updates DMF product prices only after catalogue validation.
- When enabled, payment recording queues eligible new paid orders. The background worker creates/finds and submits an ERPNext Sales Invoice configured for POS use (is_pos=1), with payment rows and Update Stock enabled. Historical payments/orders are not backfilled.
- A fresh paid-order test and matching submitted Sales Invoice/Stock Ledger Entry verification are still required before claiming live stock deduction is fully verified.

## Source and database layout

- source-code/backend — Express API, tests, migrations runner, ERPNext client/service, invoice builder, and export worker.
- source-code/customer-kiosk, cashier-pos, kitchen-view, customer-order-display — frontend applications.
- source-code/kong, docker, compose.kong.yaml — gateway and runtime configuration.
- database/schema — submission mirror of the PostgreSQL schema.
- database/migrations — submission mirror of numbered migrations 001–012.
- source-code/database — runtime schema, seed, and isolated staging baseline.
- source-code/backend/migrations — runtime migration source of truth, 001–012.
- deployment-evidence — application UI, VPN, ERPNext, backend/database tests, historical bug evidence, and separate-machine workstation evidence.

## Verification notes

- Historical backend regression suite: 183 passed / 0 failed on 19 December 2026; raw console output was not archived separately. Current submission audit on 21 December: 169 non-Docker tests passed; three Docker-dependent migration tests remain unverified because the Docker Desktop Linux engine was unavailable.
- Clean PostgreSQL 18 staging bootstrap and idempotent migration validation are recorded in deployment-evidence/database-tests/.
- ERPNext catalogue validation recorded 20 of 20 mapped products.
- The ERPNext invoice export workflow is implemented, but live stock deduction remains pending a fresh approved test order and matching Stock Ledger Entry.

## Security and privacy

No populated .env files, passwords, API keys/secrets, access tokens, private keys, TLS private certificates, database backups, or live database dumps should be included. Use the sanitized .env.example as a template only. Keep real credentials and certificates on the deployment host and outside source control.

## Start here

1. Read System-Architecture.md and view System-Architecture.svg.
2. Read API-Dictionary.md.
3. Follow System-Manual.md for user workflows.
4. Follow Deployment-Instructions.md only on an isolated test host after preflight checks.
5. Read ERPNext-Integration-Readiness.md before enabling ERPNext write/export behavior.


