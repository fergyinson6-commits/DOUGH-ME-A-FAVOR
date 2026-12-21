# Historical File Audit — 18 December 2026

> This is a historical snapshot. Its 137-file comparison and source-mirror findings predate the 21 December source refresh and are superseded by Submission-Compliance-Audit-2026-12-21.md. Use the newer audit for current submission status.

# Laptop 1 File and Evidence Audit

**Audit date:** 2026-12-18  
**Main project:** `C:\Users\JOAN OLIVAR\Desktop\Dough Me A Favor`  
**Submission folder:** `DOUGH-ME-A-FAVOR-SUBMISSION`  
**Historical gateway host at audit time:** previous gateway host, project root C:\\DoughMeAFavorGateway

## Current deployment correction — 19 December 2026

This audit originally described the 18 December split-host gateway placement. That placement has changed. The current Kong CE and Nginx deployment is on Laptop 1, alongside the DMF Express backend and PostgreSQL. Laptop 2 continues to host ERPNext/HRMS. Laptop 2 is the Cashier POS workstation; Laptop 3 is the Kitchen View workstation. Both connect to Kong CE on Laptop 1 over private HTTPS. The architecture, deployment instructions, system manual, and gateway evidence notes have been updated to reflect this newer state. The old previous gateway host gateway details below are retained as historical audit context only.

## 1. Source-code comparison

- Compared the main project source against `submission/source-code`, excluding dependencies, Git metadata, populated environment files, backups, and the submission folder itself.
- 137 relevant files were checked. There were **0 content mismatches**.
- Documentation files in the main docs folder are maintained separately from the source-code mirror. The two ERPNext documents and the three System Architecture files are now available in both main docs and submission documentation.
- The submission's `source-code/database/schema.sql` is identical by SHA-256 to the main `database/schema.sql`.

## 2. Confirmed duplicate copies

These are exact mirrors, not evidence of corrupted source:

- All 11 SQL migration files in `submission/database/migrations` match the 11 runtime files in `submission/source-code/backend/migrations` and the main `backend/migrations` folder.
- The schema file in `submission/database/schema/schema.sql`, `submission/source-code/database/schema.sql`, and main `database/schema.sql` has the same SHA-256.
- The main project source and submission source mirror have no content differences in the 137 checked files.

**Recommendation:** Keep the runtime source of truth at `source-code/backend/migrations` and `source-code/database/schema.sql`. If the separate `database/migrations` and `database/schema/schema.sql` copies are retained for school packaging, label them clearly as submission mirrors. Do not remove either mirror until the submission format is approved.

## 3. Redundant backup snapshot and dependency folders

- `source-code-before-refresh-20261218` is a complete pre-refresh snapshot inside the submission folder: 894 files, about 24.6 MB.
- It contains a second `backend/node_modules` folder (766 files). The current `source-code/backend/node_modules` also contains 766 files.
- Neither dependency folder is required in a source submission; dependencies can be recreated from the lockfile with `npm ci`.
- The current ZIP listing did not show the pre-refresh snapshot, but the snapshot remains inside the submission folder itself.

**Recommendation:** Move the pre-refresh snapshot to a clearly named archive folder outside the submission package, and exclude both `node_modules` folders from the final package. This is a proposed cleanup only; no backup or dependency folder has been deleted or moved.

## 4. Existing ZIP

- `DOUGH-ME-A-FAVOR-SUBMISSION.zip` was last modified at 1:40 PM on 2026-12-18.
- It predates the latest clean-bootstrap evidence, baseline/seed additions, selected screenshots, bug-history index, and documentation updates.
- **Recommendation:** Do not submit this ZIP. Rebuild and inspect it only after the separate-machine evidence and screenshot review are complete. Keep the existing ZIP until the replacement has been verified.

## 5. Main project files that must remain local

The main project contains populated environment files, a database staging environment file, SQL backup material, and multiple `.bak` / `.before-` rollback copies. Only filenames and sizes were inventoried; credential contents were not opened.

- Keep `backend/.env`, `backend/.env.test`, and `database/.env.staging` private on the Laptop 1.
- Keep `database/backups/` and migration/source rollback copies until their retention is deliberately reviewed.
- Do not copy environment files, database backups, or rollback files into the school submission or the previous gateway host gateway host.
- The Git working tree contains existing modifications/deletions. They were not reverted, staged, or cleaned during this audit.

## 6. Historical previous gateway host gateway host (18 December 2026)

The current `C:\DoughMeAFavorGateway` already contains the four frontend folders, shared assets/product images, Kong configuration (`kong.yml`), Nginx configuration, gateway runtime configuration, and gateway Compose file.

**Historical note:** At the time of this 18 December audit, previous gateway host hosted only the frontend/Kong gateway. This placement has since been superseded. The current Kong CE deployment is on Laptop 1 with the DMF backend and PostgreSQL. Do not treat this historical recommendation as current deployment guidance.

## 7. Screenshot review

- The Laptop 1 `Pictures\Screenshots` folder contains 731 image files overall.
- All 731 image files (729 PNG and 2 JPG) were inventoried and reviewed in numbered contact sheets. Relevant DMF screenshots were then opened individually at full size. Unrelated school, personal, gaming, and unrelated software screenshots were excluded.
- Four actual application screenshots captured on 2026-12-17 were copied under descriptive names: Customer Kiosk, Cashier POS, Kitchen View, and Customer Order Display. The originals in Pictures were not moved or deleted.
- Four generic Laptop 2 ERPNext screenshots already in the submission were renamed descriptively in the submission folder only.
- Historical bug screenshots were copied into `deployment-evidence/bug-history/` with a status index.
- The obsolete `dmf-erp.test` DNS/fetch-failure screenshot was not copied because it shows an outdated endpoint; the later authenticated API success screenshot is included instead.
- A Customer Order Display screenshot containing order numbers 003 and 004 was not copied because it has not been confirmed as test-only. A separate clean Customer Order Display screenshot with no orders is now included. The KDS DevTools screenshot showing the CORS error also contained order numbers and item details; its submission copy remains in the main project audit-hold folder.

### Screenshot requiring replacement

`deployment-evidence/ERPNext/DMF-ERP-09-POS-Invoice-DMF-Order-Number.png` contains a terminal window showing an OS username and an unrelated chat pane. Replace it with a clean crop or fresh screenshot before final public submission.

## 8. Changes already made during this review

- Copied `docs/ERPNext-POS-Profile-Draft.md` into submission documentation. It remains explicitly marked DRAFT ONLY.
- Updated the ERPNext readiness report to the latest verified 183-pass/0-fail backend test result; the earlier 149-pass report remains historical evidence.
- Updated the submission documentation README and database README with the verified PostgreSQL 18 bootstrap procedure.
- Added descriptive filenames for selected application UI and ERPNext screenshots.
- The 18 December audit rebuilt System-Architecture.md, System-Architecture.mmd, and System-Architecture.svg for the then-current split-host deployment. On 19 December, the architecture was updated again: Kong CE and Nginx are now on Laptop 1 with the DMF backend and PostgreSQL; ERPNext/HRMS remains on Laptop 2.
- Embedded actual Customer Kiosk, Cashier POS, Kitchen View, and Customer Order Display screenshots in the architecture documentation and SVG.
- Corrected the misnamed Customer Order Display screenshot that had previously been labeled as a Kitchen View image; added a separately verified Kitchen View screenshot.
- Added `deployment-evidence/bug-history/README.md` to explain historical error screenshots and current resolution status.
- Updated the deployment evidence index and submission checklist.
- No project source code was deleted. No original screenshot in Pictures was moved or deleted. No file was transferred to or removed from previous gateway host.

## 9. Proposed cleanup requiring approval

1. Move `source-code-before-refresh-20261218` outside the submission folder into a dated local archive.
2. Remove the two `node_modules` folders from the submission folder after confirming the package lockfiles are present; they are reproducible and not source.
3. Keep the migration/schema mirrors but label them as mirrors, or remove the extra copies only if the school submission structure does not require them.
4. Replace the flagged DMF-ERP-09 screenshot.
5. Rebuild the ZIP after all final evidence is approved.

**No destructive cleanup has been performed.**





