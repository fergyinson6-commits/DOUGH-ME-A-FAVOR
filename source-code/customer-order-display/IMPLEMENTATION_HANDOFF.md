# Customer Order Display Implementation Handoff

## Status

The separate Customer Order Display frontend is implemented. It is read-only
and uses the existing `GET /api/customer-order-display/orders` endpoint. No
database writes, migrations, or backend changes were made for this display.

## Completed features

- Branded status page with live date/time, connection indicator, last-update
  time, footer, and PREPARING / PLEASE COLLECT columns.
- Uses the supplied pepperoni and pizza-photo backgrounds with color overlays.
- Renders only numeric public order numbers from the API; ignores unrelated
  response fields.
- Shows group counts and per-column empty states, and replaces orders with the
  latest successful API response.
- Polls every five seconds, prevents overlapping requests, aborts timed-out
  requests, and stops its timers/active request on `pagehide`.
- Shows loading and disconnected states, retains the last successful orders
  during an outage, and recovers automatically.
- Responsive layout; configured for the existing local API on port 3000.

## Files created and modified

Created for this display:

- `index.html` — page structure and local API base configuration.
- `app.js` — API fetch, validation, rendering, polling, clock, and connection
  state.
- `styles.css` — display styling and responsive layouts.
- `app.test.js` — focused order-feed normalization tests.
- `assets/pepperoni-background.jpeg` — supplied pepperoni image.
- `assets/cheese-pizza-background.png` — supplied pizza-photo image.

Also created:

- `IMPLEMENTATION_HANDOFF.md` — this handoff.

Modified:

- `../README.md` — documents the Customer Order Display and its local URL.
  The README also contains broader uncommitted changes unrelated to this
  display; those were preserved.

## Verification results

### Automated checks

- `node --test .\customer-order-display\app.test.js` — **passed**: 2 tests, 0
  failures. Covers valid public-number groups and invalid feeds/values.
- `node --check .\customer-order-display\app.js` — **passed**.

### Actual local backend/API checks

- A real GET to
  `http://127.0.0.1:3000/api/customer-order-display/orders` returned
  `{ "status": "success", "orders": { "preparing": [], "please_collect": [] } }`.
  This confirms reachability and the expected response shape, but there were
  no orders in either group at test time.
- In the browser, the page loaded from the local static server, connected to
  that API, reported SYSTEM ONLINE, and showed both empty states.
- The logo and both background images loaded successfully (HTTP 200 for the
  background assets).

### Simulated browser checks (mocked API responses; not real orders)

- Mocked PREPARING `003` and PLEASE COLLECT `008`; verified placement, counts,
  and that a private customer-name field was not rendered.
- Mocked the next response with PREPARING empty and PLEASE COLLECT `009`;
  verified the earlier orders were removed and the new group/count displayed.
- Aborted a later mocked request; verified CONNECTION LOST and that `009` was
  retained as the last successful result.
- Simulated an initial request failure; verified the page did not claim SYSTEM
  ONLINE and showed its retry warning. Removing the mock restored the actual
  local API connection.

### Layout checks

- At 1920×1080, the page fit the viewport without scrolling or horizontal
  overflow.
- At 390×844, there was no horizontal overflow. Narrow screens use a
  vertically stacked layout and may scroll vertically.
- The preview server used for browser testing was stopped afterward.

## Real-order verification still needed

The live API had no orders during verification, so the following lifecycle
checks remain unverified against actual order data:

1. Confirm a real eligible paid PREPARING order appears with the correct public
   number in PREPARING.
2. Confirm a real eligible paid READY order appears in PLEASE COLLECT.
3. Confirm that after the cashier records collection, the order disappears
   from PLEASE COLLECT on the next successful five-second refresh.
4. Confirm the above against the intended staging data and browser origin.

No order was created, updated, or collected as part of this implementation or
verification.

## Run commands and URLs

Ensure the intended local database is available first. In a terminal opened at
the repository root, start the normal staging backend:

```powershell
Set-Location .\backend
npm run start:staging
```

As previously confirmed, this launcher uses `backend/.env.test` and targets
`127.0.0.1:5433` / database `dmf_test`; no credentials are recorded here.

In a second terminal opened at the repository root, serve the static frontend:

```powershell
python -m http.server 8000
```

Open:

- Customer Order Display: `http://localhost:8000/customer-order-display/`
- API used by default: `http://127.0.0.1:3000/api/customer-order-display/orders`

The frontend defaults to API base `http://127.0.0.1:3000`; `index.html` allows
overriding it with `window.DMF_API_BASE_URL`.

## Repository state and scope

The pre-handoff `git diff --stat` reported **25 tracked files changed, 2,807
insertions, and 3,874 deletions**. This excludes untracked files/directories.
The pre-handoff `git status --short` also showed untracked `customer-order-display/`
and other work. Adding this handoff creates one more untracked file.

The display implementation itself created only the files listed above and
edited `README.md`; it did not edit existing application source, backend source,
or database files. However, the current worktree already reports unrelated
changes in existing applications, backend files/migrations/tests, and
`database/schema.sql`, as well as deleted legacy files. Those changes were
preserved and are not represented as changes made by this display task. Review
the live `git status --short` before deciding what to keep or commit.

No commit, push, reset, or discard was performed.
