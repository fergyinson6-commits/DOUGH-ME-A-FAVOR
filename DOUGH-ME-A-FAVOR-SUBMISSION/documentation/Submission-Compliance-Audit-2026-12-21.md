# Submission Compliance Audit

**Audit date:** 21 December 2026  
**Audited folder:** DOUGH-ME-A-FAVOR-SUBMISSION

## Requirement review

| Required component | Location | Audit result |
|---|---|---|
| Complete source code and README | source-code/ and source-code/README.md | Updated from the current project folders; environment files, backups, and node_modules excluded from the refresh |
| API Dictionary | documentation/API-Dictionary.md | Rewritten against the current backend routes, authentication, KDS guard, and ERPNext export worker |
| System architecture diagram | documentation/System-Architecture.md, .mmd, and .svg | Current Mermaid and SVG diagrams updated for the four-laptop topology; older PNG retained as reference only |
| System manual | documentation/System-Manual.md | Present; member responsibilities and current workflows included |
| Database scripts | database/ and source-code/database/ | Schema, seed, staging baseline, and migrations 001–012 included |
| Deployment instructions | documentation/Deployment-Instructions.md | Updated; migration paths and both ERPNext export flags corrected |
| Proof of deployment on a separate machine | deployment-evidence/separate-machine/, vpn/, ERPNext/ | Evidence included for Dell ERPNext host and separate Laptop 3/4 client workstations; not proof of full DMF Core installation on each client laptop |
| List of members and responsibilities | List Of Members/List Of Members.md | Standalone member list created; matches System Manual |

## Corrections performed during this audit

- Refreshed the submission source-code folders from the current project source.
- Included the ERPNext invoice builder, export worker, export tests, and Migration 012 that were missing from the earlier source mirror.
- Excluded populated .env files, test/staging environment files, backups, node_modules, and database backup folders from the source refresh.
- Updated the separate database migration mirror to include Migration 012 and refreshed the schema mirror.
- Rewrote the API Dictionary to include staff authentication, staff administration, ERPNext catalogue routes, and the background paid-order export workflow.
- Added a standalone List Of Members document.
- Removed four sensitive, personal-context, or obsolete screenshot copies from the submission and archived them outside the package; originals were preserved.
- Moved two byte-identical Laptop 3 screenshot duplicates out of the submission, keeping one copy of each.
- Archived seven additional Laptop 3/Laptop 4 screenshots that were incomplete, unrelated, showed an untrusted certificate state, or exposed personal device-list information; retained the successful Laptop 3 TCP check and Laptop 4 live order-display proof.
- Added a root submission README mapping all eight required items to their locations.
- Moved the old source-code-before-refresh-20261218 snapshot to the project-level _local-archive folder, outside the submission package; the historical files were preserved.
- Updated the documentation and evidence indexes to describe what the screenshots prove and what they do not prove.
- Updated the KDS proxy test expectation to match the current Compose network address; the focused KDS test file passed all 6 tests.
- Ran the refreshed submission backend suite with Docker-dependent migration tests excluded: 169 passed, 0 failed; the TAP report is archived in deployment-evidence/api-tests/. Three Docker-dependent migration tests remain unverified because the Docker Desktop Linux engine was unavailable.

## Items still requiring attention before final hand-in

1. If the ERPNext POS custom-field proof is required, capture a clean replacement without usernames or unrelated chat content.
2. Run the three Docker-dependent migration tests with Docker Desktop Linux engine available; archive the complete current test output. The historical 183-pass result has no raw output file.
3. Capture a current Laptop 1 route-check from another authorized device if the assessor expects current cross-machine HTTP proof.
4. Perform an approved test-only new paid order and verify the matching submitted ERPNext Sales Invoice and Stock Ledger Entry before claiming live stock deduction is complete.


## Safety and preservation

No live orders, payments, ERPNext invoices, inventory balances, or database records were changed during this documentation/source packaging audit. Original project files and source screenshots were not deleted. Real credentials and private certificates were not copied into the refreshed source package.








