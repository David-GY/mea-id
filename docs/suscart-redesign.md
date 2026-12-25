# SUScart walkthrough and maintenance guide

[Open SUScart](https://david-gy.github.io/mea-id/). The release uses the original Google Sheets workbooks, service URLs and account roles. Use the local preview below for practice. Live submissions change shared records.

## Try it in two minutes

In the portable demo, extract the whole ZIP and open **SUScart review.html**. Compare the item screen at phone and desktop sizes. Choose **Open preview** to use the app. To run the same sample app from source, use `node tests/serve-preview.js` and visit [the local preview](http://127.0.0.1:8787/). The yellow bar changes the fictional account. **Reset** restores the sample data.

1. As **Member**, open **Supplies → Whiteboard Markers**. Set the quantity to 2 and tap **Borrow** at the bottom. The cart now contains two markers to return. No second save is needed.
2. Open the same item, change the quantity to 1 and tap **Consume**. **Cart** now shows two separate lines. The recorded stock check counts all three markers. Reopening the item from Supplies and saving the same action replaces that line’s quantity.
3. In **Cart**, edit a line and switch its action. If this would combine two lines, confirm the merge or go back. Remove a line and use **Undo** to restore it in place.
4. Open **Walkie Talkie**. Its only cart action is **Borrow**. The approval label comes from the catalog. Checkout sends the request for review. Saving to the cart alone creates no loan or request.
5. Open **Requests**. Find the sample partly returned loan and record a return. Change the role to **SUS admin** to try the separate sample review queue.

Use only sample details. Choose **Sign in** to try ID `260106` or simulated Google sign-in. The preview uses local storage, blocks network connections and disables the production service worker. It never needs a school password.

## What each person can do

| Person in the sample | What to check |
| --- | --- |
| Member and guest | Browse, check out and return eligible personal loans. A guest gets no project or staff access from a school email alone. |
| ID only | Save a local cart, return personal loans and read assigned project history. An ID alone cannot authorize project corrections. |
| Project lead | Use a verified account to record assigned project returns and delete or restore eligible records. Restore a deleted loan before recording its return. |
| SUS admin | Review special requests, correct eligible quantities and projects, and inspect maintenance status. A corrected quantity cannot fall below the number already returned. |
| Admin · ID only | Open ID Tracker and SUS Dashboard. Inventory approvals and administrative edits still require a verified admin. |
| ID tracker | Choose a destination and move sample ID `260101`. The separate offline test checks that a queued move waits for confirmation. |
| Dashboard viewer | Inspect readiness, project rosters and activity. This role cannot move IDs. |

Home and the navigation reflect the current account. The scripts check permissions again on each protected operation. A printed department name on an item is descriptive and grants no permissions.

## Where information lives

| Task | Workbook and tab | Maintenance rule |
| --- | --- | --- |
| Update a supply | **[2627] MEA Room Inventory** → `Inventory` or `Special Inventory` | Keep columns A–F in order. They hold ID, title, quantity, location, category and notes. Keep IDs stable. For a special item, E supplies the approval department, with SUS as the fallback. A nonnumeric count means availability needs checking. |
| Trace a checkout or return | Same workbook → `Borrow`, `Consume`, `Return`, `Special Requests` | Use these staff views for lookup. The append-only `_MEA_EVENTS` journal records the transactions. Make corrections through the app so history and balances agree. |
| Investigate a saved cart or receipt | Same workbook → `Accounts`, `_MEA_DRAFTS`, `_MEA_REFERENCES`, `_MEA_RECEIPTS` | These are managed by the inventory script. A delivery problem can occur after a successful save. |
| Check a roster or role | **[SUS] MEA ID tracker** → `MAIN`, `CBAB`, `ACCESS` | Check the member ID, project flags in MAIN I–AB, and the separate CBAB roster. Check for a single matching ACCESS row and the correct level. |
| Trace an ID move | Same workbook → `INVENTORY`, `W/Proj`, `DEPLOYED`, `PRINTING` | Use ID Tracker to move a card. Use `ACTIVITY_LOG` for events and `IDEMPOTENCY_LOG` to investigate duplicate attempts. |

[Inventory script](../apps-script/inventory-v2.gs) handles supplies, account carts, returns and decisions. [Tracker script](../apps-script/sus-dashboard-reference.gs) handles IDs and dashboard reads. [School sign-in](../school-auth.js) uses Supabase. Keep credentials out of shared notes. See the [existing deployment guide](../DEPLOYMENT-SUSCART.md) for the configuration and rollback procedure.

**Suggested handover improvement.** Link a one-page, read-only directory from each workbook. For each task, list the owner, tab, fields staff may change, and the corresponding app screen. Use saved filter views for staff searches. Protect script-managed columns, preserve header names and order, and rehearse ownership transfers in a copy first. These are recommendations only.

### When a save is unclear

- **No checkout confirmation** — use **Check submission**. The app reuses the original identifier so a lost reply can be reconciled. Avoid creating a second order.
- **Decision saved, email failed** — keep the recorded decision. Share the reference with the requester through the usual channel and ask them to check Requests. A verified admin can inspect receipt delivery and the last reconciliation under **Settings → Inventory maintenance**.
- **Email unconfirmed** — the decision is saved. Check with the requester before following up. Retrying that decision looks up the original receipt status and does not send another email.
- **Interrupted ID batch** — retry the original batch. Its saved operation ID connects each move to its audit event. Keep the activity and retry logs in append order.
- **Offline** — an ID-only checkout can wait in the queue. School accounts keep a draft until they reconnect. A queued tracker move still needs confirmation. Check the status before repeating the action.

## Release checks on 26 December 2026

- Google Apps Script passed 26 checks on new staging spreadsheets with synthetic people, supplies and IDs. The runner isolated identity, email and external resources. It exercised both service handlers, the original locks and real Sheets operations. The four regression cases covered an interrupted second audit write, an approval response lost after dispatch, padded retry IDs and repeated event IDs across pages.
- The release suite passed 170 automated tests. Additional browser runs used the release handlers with simulated Sheets and school accounts in Chromium, Firefox and WebKit. The tests cover lost replies, failed receipt preparation, uncertain dispatch, offline recovery, role restrictions, the cart and returns.
- Google confirmed inventory version 18 and tracker version 11 with their previous URLs and permissions. The live read checks verified the catalog and denial of unauthorized activity access. Production orders, inboxes, live school sign-in and physical NFC hardware were outside the automated runs.

## Earlier preview verification on 25 December 2026

The 16:16–16:20 Singapore time run used Node 24.24.0, Playwright 1.66.1 and axe-core 4.14.1. All 12 test commands exited successfully. Browser counts include each engine’s run of a scenario.

| Area | Result |
| --- | --- |
| Node suite | 148 passed, 0 failed or skipped |
| Chromium, Firefox and WebKit | 84 passed across account access (6), cart actions (15), requests and returns (21), staff tools (24) and reflow (18) |
| Mobile layout | 3 account types × 5 widths × 5 views, plus sign-in return on two portrait layouts and one landscape layout |
| Accessibility | 168 Chromium scans across 21 states, four themes and two widths (390 and 1366 px). No violations reported for the selected axe WCAG A/AA and best-practice rules. Additional checks covered keyboard focus, Back, 200% text and 320 px layouts. |
| Offline recovery | 6 checks across the three engines with the actual service worker in an isolated local scope. All 51 app shell resources cached. ID-only checkout replayed once. The school draft survived and the tracker move synced. |
| Loading | With a simulated 1.2 s read, the cold view was usable in 1.48 s at 390 px and 1.44 s at 1280 px. Cached catalog and history painted in 24–32 ms in this run. These measurements apply to the local fixture. |
| Portable demo | Three engines passed local sign-in, role changes, sample checkout, staff tools and reset with external traffic blocked. All 79 extracted files matched the originals. The comparison displayed all 40 images and opened the preview in each engine. |

These scenarios use fictional records and simulated users. Automated checks cannot establish how people experience the app with a screen reader. No live sign-in, spreadsheet writes, email delivery or physical NFC reads were tested. For future device checks, use designated accounts and an Android NFC device with the staging service. Ask a member and an operator to complete a checkout and a return without guidance.

## Repeat the checks

From the repository root, run the following in PowerShell. Node alone runs the unit tests and preview server. The browser tests require `playwright` and `axe-core` available to Node, with Chromium, Firefox and WebKit installed. Set `NODE_PATH` if the modules are installed outside the checkout. The export command requires a new directory.

```powershell
node --test tests/*.test.js
$env:BROWSER_CHANNEL = 'chromium'
$env:ENGINES = 'chromium'
node tests/mobile-layout.browser.js
node tests/loading-performance.browser.js
$env:THEMES = 'dark,garden,coffee,plum'
foreach ($width in '390','1366') {
  $env:WIDTH = $width
  node tests/accessibility.browser.js
}
Remove-Item Env:WIDTH
$env:ENGINES = 'chromium,firefox,webkit'
foreach ($name in 'accounts','cart-actions','requests','operations','reflow','offline') {
  node "tests/$name.browser.js"
}
$sample = Join-Path $env:TEMP ("suscart-" + [Guid]::NewGuid())
node tests/serve-preview.js --export $sample
node tests/portable-preview.browser.js $sample
```

The [role fixture](../tests/role-fixture.js) supplies sample responses. The [offline test](../tests/offline.browser.js) runs the real app shell in a disposable local scope. Neither requires production credentials.
