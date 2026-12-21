# Deployment Instructions

## Scope and current status
Laptop 1 is the DMF Core and Gateway host: Kong CE, Nginx, Express backend, and PostgreSQL. Laptop 2 hosts ERPNext 16 and Frappe HRMS and is the Cashier POS workstation. Laptop 3 is the Kitchen View workstation. Both browser clients connect to Kong CE on Laptop 1 over private HTTPS. Laptop 4 is the Customer Order Display workstation.

## Prerequisites
- Windows 11 with Docker Desktop and WSL2 enabled.
- Git and Node.js/npm for source-level tests.
- Tailscale installed and devices authorized in the same private tailnet.
- Existing PostgreSQL database and network provisioned for DMF.
- Local TLS certificates generated outside the repository.
- A sanitized environment file created from .env.example; never copy production credentials into the submission.

## VPN connectivity evidence

The following evidence images were captured from live Tailscale status and Windows service checks on both endpoints. At capture time, the Tailscale service was Running on each device, and each device listed the other as an online peer.

**Laptop 1 — Acer**

![Laptop 1 Tailscale VPN status](../deployment-evidence/vpn/DMF-VPN-01_Laptop-1-Acer.png)

**Laptop 2 — Dell**

![Laptop 2 Tailscale VPN status](../deployment-evidence/vpn/DMF-VPN-02_Laptop-2-Dell.png)

Laptop 1 VPN IPv4: `100.118.18.1`. Laptop 2 VPN IPv4: `100.65.4.28`. These images establish VPN service and peer status at the time of capture. The separate `deployment-evidence/ERPNext/DMF-ERP-10_Acer-to-Dell-Tailscale-TCP-Connectivity.png` is the additional TCP reachability evidence; neither VPN status image alone proves the DMF application routes or a complete order transaction.

## Environment configuration
Create source-code/backend/.env on the target host from source-code/backend/.env.example and fill values locally:
- DB_HOST, DB_PORT, DB_NAME, DB_USER, DB_PASSWORD

- The paid-order export queue is enabled with ERPNEXT_POS_INVOICE_EXPORT_ENABLED=true. The background worker also requires ERPNEXT_POS_INVOICE_EXPORT_WORKER_ENABLED=true. Both flags and the ERPNext HTTPS/API configuration must be present on the backend host. Keep credentials in the local environment only; never include them in the submission.

Never commit or submit the populated environment file.

## Local source validation
From the submission root:

```powershell
cd source-code\backend
npm ci
npm test
```

Record the actual result. A historical 2026-12-19 run completed with 183 passing tests and 0 failures, but its raw output was not archived. During the 2026-12-21 submission audit, 169 non-Docker backend tests passed; three Docker-dependent migration tests were blocked because the Docker Desktop Linux engine was unavailable. The 169-pass non-Docker TAP report is archived at deployment-evidence/api-tests/BACKEND-TEST-002_169-PASS-0-FAIL_NON-DOCKER_2026-12-21.txt. Run the full 172-test suite with Docker Desktop running before final signoff. The deployed backend container on Laptop 1 was previously rebuilt and its health endpoint returned HTTP 200. The live Sales Invoice and Stock Ledger Entry flow still requires a fresh paid-order verification.

## Database
- Review `source-code/database/schema.sql`, `source-code/database/seed.sql`, `source-code/database/baseline-staging.sql`, and `source-code/backend/migrations/001–012` before use. The `database/` folder contains submission mirrors.
- Take a verified backup of the target test database.
- Confirm the target database is empty/test-only and that no existing customer orders/payments will be overwritten.
- For the current staging bootstrap path, create a fresh PostgreSQL 18 database named `dmf_test`, apply `source-code/database/schema.sql`, then `source-code/database/seed.sql`, then `source-code/database/baseline-staging.sql` using `psql -v ON_ERROR_STOP=1`. The baseline script is intentionally guarded to refuse any database whose name is not `dmf_test`; it verifies structures for migrations 001–004 before recording those versions.
- Configure the backend DB environment variables to point only to that isolated database, then run `node migrate.js` from `source-code/backend` to apply migrations 005–012. Run it a second time to verify idempotency.
- This exact sequence passed on a fresh disposable PostgreSQL 18 container on 2026-12-18. Evidence: `deployment-evidence/database-tests/DB-BOOTSTRAP-002_Clean-PostgreSQL18-Verified-Baseline_2026-12-18.txt`.
- Do not point this staging-only baseline script at the live DMF or ERPNext database.

## Kong deployment preflight
The Compose file expects the existing external Docker network database_default, the existing dmf-postgres database container, and certificate files under the local application data certificate directory. This is not a self-contained clean-host deployment package.

Before running it on another computer:
1. Create a separate test PostgreSQL container/database and a dedicated Docker network; do not reuse production database volumes.
2. Adapt the Compose external network and database hostname for the isolated test environment.
3. Create test-only TLS certificates outside the repository.
4. Review the Kong port binding. The current file publishes 0.0.0.0:8443:8443; restrict inbound access to the private Tailscale interface/firewall policy before enabling it.
5. Verify the KDS write settings and exact allowed origins for that test deployment.
6. Set ERPNext integration credentials only if using a dedicated test ERPNext site; otherwise leave ERPNext integration unconfigured.

Then validate:

```powershell
docker compose -f source-code\compose.kong.yaml config -q
docker compose -f source-code\compose.kong.yaml up --build -d
docker compose -f source-code\compose.kong.yaml ps
```

These commands are a template; the Compose file must first be adapted to isolated host resources and network.

## Health and route checks
Use the deployment's private HTTPS address and verify:
- /api/health
- /api/products
- /customer-kiosk/
- /cashier-pos/
- /kitchen-view/
- /customer-order-display/

Capture timestamped screenshots and command output with device labels and VPN IP details that are safe to disclose. Redact account identifiers and all credentials.

## Separate-machine deployment evidence

The approved architecture is a distributed four-machine deployment, not four duplicate full-stack installations:
- Laptop 1 (Acer) hosts the DMF Core, Kong CE, Nginx, Express backend, and PostgreSQL.
- Laptop 2 (Dell) hosts ERPNext/HRMS and runs the Cashier POS browser client. Its evidence includes ERPNext Docker setup, Tailscale connectivity, TCP reachability, and authenticated ERPNext API reads.
- Laptop 3 is the Kitchen View browser workstation.
- Laptop 4 is the Customer Order Display browser workstation.

The included deployment-evidence/separate-machine/ folders preserve the Laptop 2, Laptop 3, Laptop 4, and gateway screenshots. The gateway migration record also documents cross-device route checks. These materials support the separate ERPNext host and remote client workstations; they do not claim that the full DMF backend/database stack is installed on Laptop 2, 3, or 4. A second independent DMF Core installation is only required if the assessor explicitly asks for a duplicate full-stack deployment on another host.

Before final submission, strengthen the proof with a fresh cross-device screenshot showing the current Laptop 1 gateway/API routes from another authorized device, plus an isolated test-only order workflow if an approved test environment is available. Do not use production orders or payments for demonstration.
## Rollback
Stop only the test Compose project and remove only its test containers/network/volumes after evidence has been saved. Do not use broad Docker prune commands. Do not delete or recreate existing production volumes.

## Laptop 2 — ERPNext and HRMS deployment UI evidence

Laptop 2 hosts the ERPNext 16 and Frappe HRMS environment. The following original screenshots were copied from Laptop 2 into the submission evidence folder. They document the deployment prerequisites and visible ERPNext/HRMS setup screens; they are not evidence that the DMF application stack or Kong Gateway is hosted on Laptop 2.

### ERPNext deployment and runtime

**ERPNext Docker Compose deployment**

![ERPNext Docker Compose deployment on Laptop 2](../deployment-evidence/ERPNext/DMF-DEPLOY-01_ERPNext-Docker-Compose-Deployment.png)

This terminal capture shows the ERPNext Docker Compose stack being brought up, with the output reporting 35 of 35 tasks and the listed backend, frontend, database, Redis, scheduler, and worker containers starting or becoming healthy. It is a deployment-time capture, not a current live-health check.

**Docker version verification**

![Docker version verification](../deployment-evidence/ERPNext/DMF-DEPLOY-02_Docker-Version-Verification.png)

This screenshot records the Docker version check performed on Laptop 2 as part of its deployment prerequisites.

**Docker and WSL integration**

![Docker WSL integration verification](../deployment-evidence/ERPNext/DMF-DEPLOY-03_Docker-WSL-Integration.png)

This screenshot records the Docker Desktop / WSL integration verification on Laptop 2.

The separate DMF-ERP-14_ERPNext-Docker-Containers-Running-on-Dell.png evidence image shows an ERPNext container-status check. These images document the ERPNext host only; the DMF Core, Kong CE Gateway, backend API, and PostgreSQL deployment are assigned to Laptop 1.

### HRMS user-interface evidence

The following images show the minimal HRMS configuration and list screens inspected on Laptop 2. Empty list screens are described as empty; they must not be interpreted as proof that employee attendance or leave transactions have been processed.

**HR Setup dashboard**

![HR Setup dashboard](../deployment-evidence/ERPNext/HRMS/HRMS-01-HR-Setup-Employee-Master-Data.png)

**Leave Types configuration**

![Leave Types configuration](../deployment-evidence/ERPNext/HRMS/HRMS-02-Leave-Types-Configuration.png)

**Attendance list**

![Attendance list](../deployment-evidence/ERPNext/HRMS/HRMS-03-Attendance-Management-Overview.png)

The captured Attendance list is empty. No attendance transaction is demonstrated by this screenshot.

**Shift Type configuration**

![Shift Type configuration](../deployment-evidence/ERPNext/HRMS/HRMS-04-Shift-Type-Configuration.png)

**Employee management overview**

![Employee management overview](../deployment-evidence/ERPNext/HRMS/HRMS-05-Employee-Management-Overview.png)

**Working-hours settings**

![HR working-hours settings](../deployment-evidence/ERPNext/HRMS/HRMS-06-HR-Settings-Working-Hours.png)

**HR role and desk-access list**

![HR role access list](../deployment-evidence/ERPNext/HRMS/HRMS-07-HR-Roles-and-Access.png)

**Department list**

![Department list](../deployment-evidence/ERPNext/HRMS/HRMS-08A-Department-List.png)

**Designation list**

![Designation list](../deployment-evidence/ERPNext/HRMS/HRMS-08B-Designation-List.png)

The visible designation capture contains 20 of the 31 records and is therefore a partial list view.

**Employment Type list**

![Employment Type list](../deployment-evidence/ERPNext/HRMS/HRMS-09-Employment-Type-List.png)

**Leave Policy list**

![Leave Policy list](../deployment-evidence/ERPNext/HRMS/HRMS-10A-Leave-Policy-List.png)

**Leave Allocation list**

![Leave Allocation list](../deployment-evidence/ERPNext/HRMS/HRMS-10B-Leave-Allocation-List.png)

The captured Leave Allocation list is empty. It does not demonstrate an approved employee leave allocation or leave transaction.

**HRMS evidence limitation:** The available HRMS-11 Company screenshot has an active search filter and shows no company result. It is intentionally not embedded as proof of the company profile. Replace it with a fresh unfiltered screenshot before treating that item as complete. Payroll, recruitment, employee onboarding, attendance transactions, and leave transactions are not demonstrated by this screenshot set.

The original Laptop 2 screenshots remain on that device. The copied evidence files are indexed in deployment-evidence/README.md and deployment-evidence/ERPNext/HRMS/README.md.


### ERPNext business-configuration UI evidence

These additional Laptop 2 screenshots document selected ERPNext configuration screens. They are configuration/setup evidence, not proof that a new paid order has already created a Sales Invoice and Stock Ledger Entry.

**Item Price access permission**

![Item Price read-only permission](../deployment-evidence/ERPNext/DMF-ERP-01_Item-Price-Read-Only-Permission.png)

**Opening Stock draft**

![Opening Stock draft](../deployment-evidence/ERPNext/DMF-ERP-04-Opening-Stock-Draft.png)

This is a draft-state screenshot and is not, by itself, proof of a submitted opening-stock transaction.

**Opening Stock submission summary**

![Opening Stock submission summary](../deployment-evidence/ERPNext/DMF-ERP-05_Opening-Stock-Submission-Summary.png)

**Opening Stock accounting entries**

![Opening Stock accounting entries](../deployment-evidence/ERPNext/DMF-ERP-06_Opening-Stock-Accounting-Entries.png)

**GCash clearing account**

![GCash clearing account](../deployment-evidence/ERPNext/DMF-ERP-07-GCash-Clearing-Account.png)

**GCash Mode of Payment**

![GCash Mode of Payment](../deployment-evidence/ERPNext/DMF-ERP-08-GCash-Mode-of-Payment.png)

**Product catalog validation**

![ERPNext product catalog validation](../deployment-evidence/ERPNext/DMF-ERP-15_Product-Catalog-Validation-20-of-20.png)

The product catalog screenshot records the 20-of-20 mapping and price validation result. It does not demonstrate a live POS sale, payment settlement, or stock deduction from a newly paid DMF order.










