# MEA App

A mobile-first Progressive Web App for the Management Engineering Association. It combines the NFC/manual ID Tracker, the room-inventory catalog, and the SUS Dashboard in one static GitHub Pages app backed by Google Sheets and Apps Script.

## Try SUScart locally

Run `node tests/serve-preview.js` and open [the sample app](http://127.0.0.1:8787/). The yellow bar switches between fictional accounts. Select **Member**, open **Supplies**, choose **Whiteboard Markers**, set the quantity and press **Borrow** or **Consume**. Open **Cart** to review the saved line. Checkout is a separate step.

See the [SUScart walkthrough, backend map and test results](docs/suscart-redesign.md) for reviewer, project, guest and staff scenarios. Use the sample server or an exported preview for demonstrations. The regular app files use the configured services.

## What is included

- ID Operations Dashboard for Admin and Dashboard users.
- Read-only project roster with project/member selection and sheet-backed state filters.
- Interactive ID operation totals derived from one normalized tracker response.
- Project Readiness Matrix with reusable readiness calculation and traffic-light status.
- Dedicated cross-device Activity Log with a compact dashboard preview, incremental polling, cached offline fallback, visibility/online recovery, and exponential retry backoff.
- Role-aware Home, Supplies, Cart and Requests, with four themes, offline status and a dedicated ID Tracker.

## Architecture

The frontend is static and deployable to GitHub Pages. Google Sheets remain the shared source of truth:

| Source | Use |
|---|---|
| `[SUS] MEA ID tracker` (`1426S83-4R3b7Ys81thvRETPbmIiNjJtYw853gFhuj-I`) | `MAIN` as the home/member list, plus `INVENTORY`, `W/Proj`, `DEPLOYED`, `PRINTING`, `ACCESS`, `CBAB`, and new `ACTIVITY_LOG`/`IDEMPOTENCY_LOG` tabs |
| `[2627] MEA Room Inventory` | Supplies, orders, returns, reviews and account carts in the separate [inventory script](apps-script/inventory-v2.gs) |

The consolidated Apps Script is [apps-script/sus-dashboard-reference.gs](apps-script/sus-dashboard-reference.gs). It explicitly opens spreadsheet `1426S83-4R3b7Ys81thvRETPbmIiNjJtYw853gFhuj-I` and uses `MAIN` as the home/member sheet. It contains no deployed URL or access token and is intended to be the single tracker web-app script. It preserves the legacy `tracker`, `login`, `access`, and `meansList` routes, includes the optional `deets` lookup and spreadsheet-bound `bulkMove` utility, and adds the Dashboard routes. Keep the `[2627] MEA Room Inventory` backend separate.

### Important files

```text
index.html                         PWA shell and Dashboard/Activity views
inventory.js                       Existing app logic plus Dashboard navigation guard
dashboard-rules.js                 Pure Needs deployment/readiness rules
dashboard-model.js                 Pure normalization, totals, readiness, and activity merge
dashboard.js                       Read-only Dashboard UI, API client, polling, offline fallback
dashboard.css                      Responsive Dashboard/Activity styling
apps-script/sus-dashboard-reference.gs  Apps Script reference implementation
tests/dashboard.test.js            Fixture-driven rule/model/backend-contract tests
sw.js                              Network-first service worker, updated app shell and cache version
```

## Dashboard data model and formulas

The client normalizes one `dashboardData` response into member records, then derives all cards, readiness rows, and roster filters from that model. It does not calculate separate totals from separate UI components.

**Needs deployment** is centralized in `dashboard-rules.js`:

```text
requiresId === true
AND state is not DEPLOYED
AND state is INVENTORY or WITH_PROJECT
```

**Readiness percentage** is also centralized:

```text
100%                                   when no assigned member requires an ID
deployed required members / required members × 100, otherwise
```

An available ID in Inventory or With Project counts under `IDs ready`, but not as deployed. Any missing/printing/unknown required ID or data blocker makes the project red; complete deployment is green; otherwise it is yellow.

MAIN project columns are detected dynamically. A non-reserved project column with a truthy value (`Yes`, `true`, `1`, or another non-empty value other than `No`/`false`/`0`) is treated as an assignment. The separate `CBAB` roster tab is also treated as the `CBAB` project membership source, using its `ID num` column.

## Apps Script setup and migration

1. Open the `[SUS] MEA ID tracker` spreadsheet and create the required tabs if they do not exist: `MAIN`, `INVENTORY`, `W/Proj`, `DEPLOYED`, `PRINTING`, and `ACCESS`. Keep the `CBAB` roster tab available if CBAB should appear as a project option.
2. Add an `ACTIVITY_LOG` tab with exactly this header row:

   ```text
   Event ID | Server timestamp | Actor ID | Actor name | Action type | Target ID | Target name | Project | Previous state | New state | Batch ID | Device/client ID | Result | Details
   ```

3. Replace duplicate tracker router/helper files with the single consolidated `apps-script/sus-dashboard-reference.gs` source. Do not leave another file defining `doGet` or `doPost`; Apps Script silently uses the duplicate declaration that appears later. The script supports `login`, `access`, `meansList`, `tracker`, `dashboardData`, `activity`, optional `deets`, and the spreadsheet-bound `bulkMove` utility. Dashboard routes are read-only; the existing single-ID tracker route remains separate. It accepts the tracker workbook's two-row `MAIN` header layout, headered state tabs, and older headerless ID columns.
4. Deploy a new Web App version, executing as the sheet owner. Keep the existing `/exec` URL configuration in the app; Apps Script changes require a new deployment version.
5. Set the optional `ACCESS_TOKEN` Script Property and configure the same token in the existing ID Tracker settings. The Dashboard sends the logged-in actor ID and token; the backend verifies `ACCESS` levels server-side. If the project is standalone rather than sheet-bound, set `TRACKER_SPREADSHEET_ID`; the optional Digital Card lookup can use `DEETS_SPREADSHEET_ID` and `DEETS_SHEET_NAME`.
6. If the legacy tracker write path is used, keep its existing tracker-side logging and safeguards. The read-only Dashboard does not modify tracker tabs.

7. Open the PWA, sign in with an `ACCESS` record, and open Dashboard. Confirm that the displayed totals, project rosters, state filters, and activity match the tracker sheets.

The `[2627] MEA Room Inventory` Apps Script remains a separate backend and is configured through the existing Inventory Script URL field. No production Sheet data is modified by the repository test suite.

## API contract

Dashboard reads use the tracker endpoint with `action=dashboardData`, `actorId`, and optional `token`. The response is normalized from `members` plus `rawTabs` and includes `revision` and `generatedAt`.

Activity reads use `action=activity&cursor=<last event ID>`. The response contains only events after the cursor, `nextCursor`, and the current revision. The Activity Log polls about every four seconds while visible; dashboard preview refreshes more slowly. Hidden tabs pause timers and visibility/online events refresh immediately.

The Dashboard uses read-only `GET` requests for `dashboardData` and `activity`. It never sends batch moves or writes tracker state; update the source sheets through the established tracker workflow instead.

## Permissions

- `Admin`: Dashboard reads and full Activity Log.
- `Dashboard`: read-only Dashboard and Activity Log.
- `Tracker`: existing ID Tracker only.
- Ordinary users: existing ordinary-user surfaces only.

The UI hides/guards restricted navigation, but the Apps Script actions also require the actor ID to be present in `ACCESS` with the appropriate level. Hiding a button is not the authorization boundary.

## Verification

Run the repository tests with:

```text
node --test tests/dashboard.test.js tests/batch-simulator.test.js
```

The tests cover normal, missing, duplicate, conflicting, orphaned, printing, readiness, “Needs deployment”, activity de-duplication/order, and backend safeguard contracts. Apps Script execution itself requires the Google Apps Script runtime; use a copied test spreadsheet or fixtures and never the production tabs.

For a deployment smoke test, verify the sheet snapshot, state-tab conflict detection, activity added from a second browser/device, reconnect/visibility polling, cached offline display, and Admin/Dashboard/Tracker/ordinary-user access. Check both a narrow mobile viewport and a wide desktop viewport, then confirm the service worker cache version is updated and the app shell is served from the new deployment.

## Faster Suscart navigation

Inventory renders the last saved snapshot immediately and refreshes in the background. Navigation shares an in-flight request and reuses successful inventory reads for 30 seconds. Personal History prefetches after account restoration while Home is visible; History reuses reads for 15 seconds and can prefetch the selected server-authorized project. Both views have explicit refresh controls.

History snapshots remain scoped to account, login mode, project, and inventory connection. Successful writes invalidate snapshots; queued writes refresh once after replay. Offline copies display their saved status and never replace server authorization or stock validation. The service worker continues to use network-first static assets and does not cache API requests.

See [the loading plan and verification results](docs/2026-10-20-loading-performance-plan.md). Run the browser regression with `node tests/loading-performance.browser.js` when Playwright is available on `NODE_PATH`; it uses isolated fixtures with a simulated 1.2-second read delay.

## Existing limitations

- Web NFC is supported only by Chrome on Android; manual ID entry works on other browsers.
- Apps Script Web Apps do not provide persistent WebSockets, so cross-device activity is resilient cursor polling rather than a push channel.
- Cached Dashboard/Activity data is device-local fallback only and is clearly labeled; the shared source of truth remains Google Sheets.

## SUScart workflow

Borrow and Consume save separate lines for the same item. Requests tracks partial and full returns, approval decisions and project records. School sign-in through Supabase adds private cart sync across devices. ID-only submissions remain available. This UI uses the existing v2 room-inventory backend. See [deployment notes](DEPLOYMENT-SUSCART.md) for configuration, verification and rollback.

Run unit tests with `node --test tests/*.test.js`. See the [browser test instructions](docs/suscart-redesign.md#repeat-the-checks) for layout, accessibility, workflows and offline recovery.
