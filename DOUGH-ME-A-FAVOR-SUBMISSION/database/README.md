# Database Scripts

This folder is the school-submission mirror of the DMF PostgreSQL schema and migrations.

## Included files

- schema/schema.sql — submission copy of the PostgreSQL schema.
- migrations/001–012 — numbered migration scripts. Runtime source of truth: source-code/backend/migrations/.
- source-code/database/seed.sql — sample/test seed data for the isolated staging bootstrap.
- source-code/database/baseline-staging.sql — guarded staging baseline for a fresh disposable database named dmf_test.

The schema and migration files are included as source scripts. No live database dump, backup, customer/order export, or populated production database is included.

## Isolated staging bootstrap

For the documented clean-install test only, create a fresh PostgreSQL 18 database named dmf_test and apply, in order:

1. source-code/database/schema.sql
2. source-code/database/seed.sql
3. source-code/database/baseline-staging.sql
4. Run node migrate.js from source-code/backend/ to apply migrations 005–012.
5. Run node migrate.js again to verify idempotency.

The baseline script verifies the earlier schema state for migrations 001–004 before recording those versions. It is guarded to refuse a database whose name is not dmf_test. Do not run this staging-only baseline against live DMF or ERPNext databases. Back up and verify the target test database before applying scripts.

Evidence: deployment-evidence/database-tests/DB-BOOTSTRAP-002_Clean-PostgreSQL18-Verified-Baseline_2026-12-18.txt.
