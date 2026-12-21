# Dough Me a Favor — Submission Package

This folder is organized around the eight required submission components.

## Submission requirements

1. **Complete source code and README** — see source-code/README.md and the application, backend, Docker, and Kong source folders.
2. **API Dictionary** — see documentation/API-Dictionary.md.
3. **System architecture diagram** — see documentation/System-Architecture.md, documentation/System-Architecture.mmd, and documentation/System-Architecture.svg. The SVG and Mermaid source are the current authoritative diagrams; the older PNG is retained as an original reference only.
4. **System manual** — see documentation/System-Manual.md.
5. **Database scripts** — see database/README.md, database/schema/, database/migrations/, and the runtime copies under source-code/database/ and source-code/backend/migrations/.
6. **Deployment instructions** — see documentation/Deployment-Instructions.md.
7. **Proof of deployment on a separate machine** — see deployment-evidence/README.md and deployment-evidence/separate-machine/. Evidence distinguishes the Dell ERPNext host from the separate Kitchen and Customer Order Display client workstations; it does not claim that the complete DMF backend stack is installed on every client laptop.
8. **List of members and responsibilities** — see List Of Members/List Of Members.md and the matching section in documentation/System-Manual.md.

## Project overview

Dough Me a Favor is a browser-based food ordering and operations system containing the Customer Kiosk, Cashier POS, Kitchen View, Customer Order Display, Express API, PostgreSQL database, Kong CE gateway, and an ERPNext/HRMS environment on a separate machine.

## Current deployment layout

- Laptop 1 — Acer: DMF Core, Kong CE, Nginx, Express backend, and PostgreSQL.
- Laptop 2 — Dell: ERPNext 16, Frappe HRMS, and the Cashier POS browser workstation.
- Laptop 3: Kitchen View browser workstation.
- Laptop 4: Customer Order Display workstation.
- DMF communicates with ERPNext through authenticated HTTPS REST API only. The PostgreSQL and MariaDB databases are not directly connected.

## Verification and known limitations

- Historical backend run: 183 passed / 0 failed on 19 December 2026; its raw console output was not archived separately. During the 21 December submission audit, 169 non-Docker backend tests passed. Three Docker-dependent migration tests could not run because the Docker Desktop Linux engine was unavailable on the audit machine. Run those three tests with Docker running before final signoff. The archived 18 December report records 149 passed / 0 failed.
- The clean PostgreSQL 18 staging bootstrap and idempotent migration validation are documented in deployment-evidence/database-tests/.
- ERPNext product/price catalogue validation was recorded as 20 of 20 mapped products.
- The paid-order export worker is implemented for eligible new payments. A fresh paid-order test with a matching submitted Sales Invoice and Stock Ledger Entry is still required before claiming live stock deduction is fully verified.
- The deployment Compose file relies on existing host resources, including an external Docker network, database container, and locally stored TLS certificates. It is not a one-command clean-host installer. Follow the isolated-test preflight in Deployment-Instructions.md.

## Security

No populated .env files, passwords, API keys/secrets, access tokens, private TLS keys/certificates, live database dumps, or database backups are intended to be included. Keep real credentials and certificates on the deployment hosts only. The pre-refresh source snapshot is retained locally under the project-level _local-archive folder and is not part of this submission.



