# Deployment Evidence Index

This index describes the evidence actually included in this submission and states what each group can and cannot prove. Screenshots are supporting evidence; a screenshot of a configuration screen is not treated as proof of a completed transaction.

## Application UI screenshots

Folder: application-ui/

| File | What it shows | Limitation |
|---|---|---|
| DMF-KIOSK-002_Customer-Kiosk-Welcome-Screen.png | Customer Kiosk welcome screen | UI evidence only |
| DMF-CASHIER-001_Staff-Login-Screen.png | Cashier staff login screen | UI evidence only; no credentials shown |
| DMF-KDS-001_Kitchen-View-Three-Stage-Board.png | Kitchen View PAYMENT/PREPARING/READY board | UI evidence only; does not prove a live order transition |
| DMF-ORDER-DISPLAY-001_Customer-Order-Status-Board.png | Customer Order Display PREPARING/PLEASE COLLECT sections | UI evidence only; does not prove a live order transition |

## VPN and network evidence

Folder: vpn/

- DMF-VPN-01_Laptop-1-Acer.png — Laptop 1 Tailscale service and peer status at capture time.
- DMF-VPN-02_Laptop-2-Dell.png — Laptop 2 Tailscale service and peer status at capture time.
- ERPNext/DMF-ERP-10_Acer-to-Dell-Tailscale-TCP-Connectivity.png — earlier Acer-to-Dell TCP reachability check.
- ERPNext/DMF-ERP-11_ERPNext-Authenticated-API-Read-Success.png — authenticated ERPNext API read returned HTTP 200.

VPN status proves private-network membership/peer status at capture time. It does not, by itself, prove an application transaction.

## Separate-machine workstation evidence

Folder: separate-machine/

| Folder | Captured evidence | What it supports | Limitation |
|---|---:|---|---|
| Laptop 2 | 15 screenshots | Dell-side ERPNext/API certificate, integration, product mapping, backend rebuild and regression evidence | Dell is the ERPNext/HRMS host and Cashier workstation; these images do not prove the full DMF Core stack is installed on Dell |
| Laptop 3 | 1 screenshot | Separate Kitchen View workstation evidence | Workstation evidence only; Laptop 3 is a browser client, not the backend host |
| Laptop 4 | 1 screenshot | Separate Customer Order Display workstation evidence | Workstation evidence only; Laptop 4 is a browser client, not the backend host |
| kong-ce | 1 screenshot | Historical main-Acer-to-gateway connectivity evidence | Historical capture; use current Laptop 1 route checks for current deployment proof |

The current architecture is Laptop 1 (Acer) hosting Kong CE, Nginx, DMF backend, and PostgreSQL; Laptop 2 (Dell) hosting ERPNext/HRMS and the Cashier POS browser workstation; Laptop 3 hosting the Kitchen View browser workstation; and Laptop 4 hosting the Customer Order Display workstation. All client applications reach the central DMF services through Kong CE on Laptop 1.

Laptop 3 retains the successful Tailscale TCP connectivity check to the Laptop 1 gateway. Incomplete PowerShell command captures and certificate-installation screens that still showed an untrusted CA were archived outside the submission. Laptop 4 retains the Customer Order Display screenshot showing the live order feed connected; the unrelated Tailscale download page and device-list screen containing a personal email/device list were archived outside the submission.

The separate-machine evidence demonstrates that the system uses multiple machines and that ERPNext is hosted separately from the DMF Core. It does not claim that the complete DMF backend/database stack was independently installed on Laptop 2, 3, or 4.

## ERPNext / Dell deployment and configuration evidence

Folder: ERPNext/

The screenshots document ERPNext Docker/WSL setup, API permissions and connectivity, product mapping, stock configuration, POS payment mappings, and selected HRMS screens in ERPNext/HRMS/. They support the separate ERPNext host and integration setup. They do not prove a fresh paid DMF order has created a submitted Sales Invoice and the expected Stock Ledger Entry.

The flagged ERPNext POS invoice custom-field screenshot was moved outside the submission because it contains an OS username and unrelated chat content. A separate API-credential-generation screenshot that visibly displayed an API key and secret was also moved outside the submission. Two other Laptop 2 screenshots were excluded because one showed an unrelated ChatGPT pane and OS username and another showed an obsolete dmf-erp.test endpoint. Originals remain in Downloads; the archived copies are outside the submission. The Laptop 2 folder contains 15 approved screenshots.

## Backend and database test evidence

- api-tests/BACKEND-TEST-001_149-PASS-0-FAIL_2026-12-18.txt — archived backend regression result: 149 passed, 0 failed.
- api-tests/BACKEND-TEST-002_169-PASS-0-FAIL_NON-DOCKER_2026-12-21.txt — 169 backend tests passed; three Docker-backed migration integration tests are excluded because Docker Desktop was unavailable.
- database-tests/DB-BOOTSTRAP-001_Clean-PostgreSQL18-Validation_2026-12-18.txt — initial clean-bootstrap attempt and discovered baseline mismatch.
- database-tests/DB-BOOTSTRAP-002_Clean-PostgreSQL18-Verified-Baseline_2026-12-18.txt — corrected fresh PostgreSQL 18 bootstrap and idempotent migration validation. The report predates Migration 012.

A historical backend run recorded 183 passed and 0 failed on 19 December 2026; its raw console output was not archived separately. The 21 December source-package check passed 169 non-Docker tests, archived as api-tests/BACKEND-TEST-002_169-PASS-0-FAIL_NON-DOCKER_2026-12-21.txt. Three Docker-dependent migration tests were blocked because Docker Desktop was unavailable; do not describe those as passing. Do not present the archived 149-pass report as either later run.

## Duplicate image cleanup

Two byte-identical Laptop 3 screenshots with a (1) suffix were moved out of the submission into the project-level _local-archive/duplicate-evidence/Laptop 3/ folder. One copy of each image remains in the submission.

## Historical bug/error evidence

Folder: bug-history/

Selected historical failures are retained with explanations in bug-history/README.md. They are historical development records, not current failure claims.

## Remaining evidence to strengthen

- Run the full 172-test suite with Docker Desktop Linux engine available and archive the complete output; the current 169-pass non-Docker report is already included.
- Capture current Laptop 1 Docker health and all six gateway/API GET checks from another authorized machine.
- Capture a fresh, approved test-only paid order, then verify its submitted ERPNext Sales Invoice and matching Stock Ledger Entry. Do not replay historical payments or orders.
- Capture a clean ERPNext custom-field screenshot if that proof is required; the flagged image is no longer in the submission.
- Review all screenshots for personal information, customer data, usernames, and secrets before external sharing.







