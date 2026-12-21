# Kong CE Gateway Migration Record

**Historical record date:** 2026-12-18
**Current deployment update:** 2026-12-19 — Kong CE and Nginx now run on Laptop 1. Laptop 2 is the Cashier POS workstation and Laptop 3 is the Kitchen View workstation. See System-Architecture.md for the current topology.  
**Status:** Gateway migration and cross-device HTTPS route verification completed; evidence consolidation and final submission review remain in progress.

## Current deployment update — 19 December 2026

The current deployment has moved Kong CE and Nginx to Laptop 1, alongside the DMF Express backend and PostgreSQL. Laptop 2 remains the ERPNext 16 + HRMS host. Laptop 2 is the Cashier POS workstation; Laptop 3 is the Kitchen View workstation. Both are client workstations and connect to Kong CE on Laptop 1. The 18 December second-Laptop 1 gateway host and its IP/endpoint details below are historical migration evidence only; they are not the current gateway address.

## Historical deployment topology — 18 December 2026

| Role | Host | Private address / endpoint | Responsibility |
|---|---|---|---|
| DMF Core | Laptop 1 `Laptop 1` | Tailscale `100.118.18.1` | Four DMF frontends, Node/Express backend, PostgreSQL databases |
| Kong CE gateway | previous gateway host | Tailscale `100.68.159.54`, HTTPS `historical private HTTPS endpoint on port 8443` | Kong CE 3.9.3, DB-less routing, static frontend delivery |
| ERPNext / HRMS | Laptop 2 `Laptop 2` | Private Tailscale network | ERPNext 16 and HRMS; backend integration is HTTPS REST API only |

The Kong gateway host does not host the DMF backend or PostgreSQL database. The DMF backend and its PostgreSQL data remain on the Laptop 1. The backend communicates with ERPNext through its REST API; the DMF and ERPNext databases are not connected directly.

## Historical gateway deployment facts verified on 18 December 2026

- Kong CE version: 3.9.3, DB-less configuration.
- Gateway Compose project: `dmf-gateway`.
- Gateway container: `dmf-gateway-kong-1` (healthy at the last recorded deployment check).
- Frontend container: `dmf-gateway-frontend-1`.
- Gateway HTTPS listener is bound to the previous gateway host's Tailscale address on port 8443.
- TLS certificate validation succeeded from authorized devices without disabling certificate verification.
- The previous Kong container on the Laptop 1 was stopped after the new gateway route and connectivity checks succeeded. It was retained for rollback; it was not deleted.
- The network remains private to the authorized Tailscale tailnet. No public port forwarding or Funnel exposure was configured.

## Historical cross-device verification record (18 December 2026)

All checks below were HTTPS GET requests and did not create or change orders, payments, or database records.

| Evidence ID | Test origin | Verified scope | Result |
|---|---|---|---|
| KONG-CE-002 | previous gateway host | Kong and frontend Docker container status | Healthy/running at capture |
| KONG-CE-003 | previous gateway host | Four DMF frontend routes | HTTP 200 |
| KONG-CE-004 | previous gateway host | TLS certificate validation and API health | Certificate validation succeeded; health HTTP 200 |
| KONG-CE-005 | Laptop 2 | API health, products, and four frontend routes | All five requested routes HTTP 200 |
| KONG-CE-006 | Laptop 1 | API health, products, and four frontend routes | All six requested routes HTTP 200 |

The six KONG-CE-006 endpoints were `/api/health`, `/api/products`, `/customer-kiosk/`, `/cashier-pos/`, `/kitchen-view/`, and `/customer-order-display/`.

## Evidence file handling

- KONG-CE-006 was saved under `deployment-evidence/separate-machine/kong-ce/` in the submission folder.
- The original KONG-CE-006 Desktop copy was removed only after the copied file's SHA-256 hash was verified to match.
- KONG-CE-001 through KONG-CE-005 are still being curated from the source desktops. Do not mark them consolidated in the submission until each final image has been inspected and copied.
- Review all images before submission to ensure that no credentials, private keys, personal account details, or unrelated desktop content are visible.

## Historical scope limitations

This record proves the Kong gateway deployment and HTTPS reachability of the DMF services hosted on the Laptop 1 from Laptop 2 and Laptop 1. It does **not** prove that the complete DMF application stack was deployed on Laptop 2 or another isolated test host, and it does not prove an isolated end-to-end test order workflow.

At the time this 18 December migration record was prepared, the submission checklist still required:
- resolving the Kong port-binding test mismatch and rerunning the complete backend test suite;
- verifying a clean-install database bootstrap on an isolated test database;
- deploying the complete DMF stack in isolated test containers/database/ports on a separate host;
- capturing separate-host DMF health and browser-route evidence;
- completing an isolated test-only order workflow;
- reviewing all evidence for privacy/secrets; and
- producing the final ZIP after those checks are complete.

No production orders, payments, or ERPNext records were intentionally changed as part of the connectivity checks described in this record.
