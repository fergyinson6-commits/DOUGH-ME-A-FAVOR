# Bug and Error Evidence Index

This folder keeps selected historical failure evidence together with its explanation and current resolution status. These images are not claims that the same failures are still present.

| ID | Evidence | What it records | Current status |
|---|---|---|---|
| BUG-001 | BUG-001_Kitchen-Order-Feed-HTTP-404.png; BUG-001_Kitchen-Order-Feed-HTTP-404-Analysis.png | Kitchen order feed returned HTTP 404 while health was reachable. | Resolved after restarting the backend from the confirmed staging project/start mode. |
| BUG-002 | BUG-002_KDS-CORS-Preflight-Root-Cause.png | Browser preflight blocked the KDS custom X-KDS-Action request header. | Resolved by allowing the required header in the KDS CORS policy; later KDS gateway write tests passed. The original DevTools screenshot was held out of the public evidence set because the Kitchen board portion shows order numbers and item details that have not been confirmed as test-only. |
| BUG-003 | BUG-003_KDS-Staging-Startup-Server-Address-Error.png; BUG-003_KDS-Staging-Startup-Server-Address-Explanation.png | KDS staging launcher encountered a null server.address() value during startup handling. | Resolved by hardening startup/address handling and validating the launcher tests. |
| ERP-ERR-002 | ERP-ERR-002_Catalog-Service-Method-Missing-15-Failing-Tests.png | Early ERPNext catalog service tests failed because getValidatedCatalog() was not yet implemented. | Resolved by implementing the catalog validation service; later regression runs passed, and the full backend suite reached 149 passed / 0 failed on 2026-12-18. |
| OPS-ERR-001 | OPS-ERR-001_JavaScript-Pasted-Into-PowerShell-Syntax-Error.png | JavaScript source was entered directly at a PowerShell prompt, causing shell syntax errors. | Operator/tooling mistake, not an application defect; use Node.js for JavaScript execution. |

## Related non-image test evidence

- `../api-tests/BACKEND-TEST-001_149-PASS-0-FAIL_2026-12-18.txt` records the later full backend test result.
- `../database-tests/DB-BOOTSTRAP-001_Clean-PostgreSQL18-Validation_2026-12-18.txt` records the first clean-bootstrap attempt and its baseline/migration mismatch.
- `../database-tests/DB-BOOTSTRAP-002_Clean-PostgreSQL18-Verified-Baseline_2026-12-18.txt` records the corrected fresh PostgreSQL 18 bootstrap and idempotent migration rerun.

## Deliberately not copied into the public evidence set

A 2026-12-18 screenshot showed a fetch failure against the obsolete `dmf-erp.test` hostname and a DNS timeout for that old name. It was not copied here because it exposes an obsolete endpoint that could misrepresent the current private Tailscale endpoint. The later authenticated ERPNext API read-success screenshot is included instead. The original screenshot remains in the main Acer Pictures\\Screenshots folder.

Original screenshots in the Windows Pictures\\Screenshots folder were copied, not moved or deleted.
