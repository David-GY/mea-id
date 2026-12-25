# SUScart deployment

## 26 December 2026

The production app uses the existing tracker deployment at version 11 and inventory deployment at version 18. The app shell uses cache v47. The public GitHub Pages build excludes test fixtures, Apps Script sources and internal documentation. See the [walkthrough and verification record](docs/suscart-redesign.md).

- Keep both Apps Script deployment IDs, the account that runs each script, and access settings unchanged when publishing. No workbook migration is required. Leave receipt delivery in its existing mode. Synchronous approvals record dispatch outcomes in the hidden `_MEA_RECEIPTS` ledger when needed. Preserve it alongside `_MEA_EVENTS`.
- Treat `ACTIVITY_LOG` and `IDEMPOTENCY_LOG` as append-only. A duplicate event ID can receive a display key for paging. The original audit record stays intact. Check for unresolved moves before switching versions.
- For rollback, revert the UI release on the main branch and choose a fresh service-worker cache name. In Manage deployments, select tracker version 10 and inventory version 17 on the existing IDs if the corresponding service needs rollback. Preserve the logs and all new transactions. Recheck catalog availability and permissions before resuming staff operations.

## Earlier setup notes

## Member and tracker reliability release

1. Use copies of both workbooks to check the script versions and run the fixture suite. In the tracker copy, check a manual move, an application rejection, a lost acknowledgement, and two successive intentional moves of the same ID.
2. Stage the scripts before the Pages frontend. The tracker retains the old `tracker` route. The updated scanner uses `moveTracker` and requires a matching acknowledgement before clearing its queue.
3. The inventory keeps synchronous receipt delivery until an editor runs `setupInventoryReceiptWorker()`. The worker starts at the current journal end. Existing journal entries are outside its delivery range. Check the time-based trigger and the `_MEA_RECEIPTS` ledger in the copied workbook. Review entries marked `UNCERTAIN` before resending.
4. From the inventory editor, run `reconcileInventoryRows()` for the first report. A wrapper can pass the reported `nextRow` to inspect the next page. Pass `true` as the second argument to recreate missing projected records after reviewing the report. Review reported conflicts against the journal and workbook history before changing existing rows.
5. If rolling back the frontend, keep the tracker script that understands both request formats while any newer clients remain installed. Retain the journals, receipt ledger, and script properties. If rolling back the receipt worker, inspect pending and uncertain deliveries first and record which journal entries require operator follow-up.

The app remains static on GitHub Pages, with transactions and drafts in the existing inventory Sheets journal. The ID Tracker workbook is read-only for inventory permissions.

## School authentication

Supabase project: https://gxffeavbefmmycmvccsm.supabase.co. Public configuration lives in app-config.js. The inventory backend validates each access token through the fixed project's /auth/v1/user endpoint; SUPABASE_PUBLISHABLE_KEY optionally overrides the embedded public key. Never use a service-role/secret key. Firebase is no longer used.

The app offers Google OAuth with PKCE and email link/code verification. School domain is checked on the server after Supabase confirms the email. MAIN A:C (row 2 headers, row 4 data) classifies roster members; other verified student.ateneo.edu accounts are recorded as guests. Mutable names never determine membership or privileges. UID owns the cloud cart; account switching and explicit conflict choices preserve drafts. A logout suppresses automatic session restoration even offline.

Required dashboard setup:

1. Site URL and the exact MEA redirect have been saved. Set Site URL and allowed redirect to https://david-gy.github.io/mea-id/ (the trailing path matters). Add localhost only for development.
2. Enable Google provider with the project's Google OAuth client. Its authorized callback is https://gxffeavbefmmycmvccsm.supabase.co/auth/v1/callback. Enter Google client secrets only in the Supabase console, never this repository.
3. Configure the passwordless email template to include {{ .Token }} for codes. Include a supported confirmation link for link sign-in. For a custom PKCE token-hash template, use the deployed app's confirmation handling or standard Supabase confirmation URL; do not copy a server-only /auth/confirm route onto static hosting.
4. Configure production SMTP/delivery if the default Supabase sender restricts recipients. Test a real roster member and a non-roster school guest; no synthetic emails are sent by the automated tests.

The supplied public key was verified against /auth/v1/settings. Google was disabled at inspection. The console requires custom SMTP before email templates can be edited. app-config.js emailReady is false so students receive an honest setup message; set it true only after SMTP/templates and a controlled sign-in are verified. No real authentication success is claimed until dashboard setup and end-to-end sign-in are verified.

## Inventory permissions

MAIN I:AB contains project/department membership flags. False/no/0/blank do not grant access. CBAB membership is read from the explicit CBAB roster (ID num header). ACCESS A:C controls global administration: only a unique row with Level Admin grants admin rights. Duplicate or changed permission schemas fail closed. OFFICER_EMAILS is superseded.

- ID-only members may view their assigned project histories and keep existing unverified own-return behavior. Knowing an ID is not proof of identity.
- Verified project members may record returns for their project, delete and restore its history records.
- Verified ACCESS Admin accounts may view all records and edit quantity, project and committee across projects.
- Guests see and return their own eligible loans; no tracker/admin/project membership privileges are inferred from the school domain.

Permissions are re-read for each server operation. Client flags only control presentation. Returned balances and duplicate retry identifiers remain protected under the script lock.

## History corrections

Project names match after trimming, collapsing whitespace and ignoring case. The server supplies allowed project options, including old recorded labels. Personal history stays personal; Admin may choose All records. Authorization errors are explicit and do not masquerade as offline caches.

Delete is reversible: RECORD_DELETE/RECORD_RESTORE events hide or restore records without removing original orders, returns or balances. Deleted records have a dedicated view. Restore an outstanding borrowing record before recording another return. Admin edits use RECORD_EDIT events and cannot reduce borrowed quantity below confirmed returns. Record revision checks reject concurrent changes; fixed retry IDs prevent duplicates. Actor identity and prior values are retained in the journal. Visible projections receive History status in column O only when such an action occurs.

Historical sheet transactions are retained as an archive. The app reads borrow/consume history only from the transaction journal; it does not import old sheet rows or read legacy snapshots. Legacy review, reconciliation, assumed balances and migration utilities have been removed. New borrow/consume submissions and their returns retain the existing validation, authorization and audit trail. No sheet rows are deleted or reset.

Deploy the backend before the frontend. History cache v4 discards the old cached view; existing queued requests remain subject to the normal backend record lookup. No setup or migration is needed for the existing workbook.

## Rollout and rollback

Deploy apps-script/inventory-v2.gs to the existing inventory project, preserving execute-as and access settings. No new setup/migration is required on an already migrated Version 9 workbook. Run integration tests on a copy with receipts suppressed. Publish backend before frontend; service-worker cache is mea-app-v15.

Run node --test tests/*.test.js and node tests/serve-workflow-fixture.js. The fixture intercepts service calls and must never be deployed.

Rollback to the previous frontend commit and backend Version 9 together. Retain journal events and added columns; never overwrite newer real transactions with a workbook backup. Reverting code does not undo confirmed real returns or edits.


## October 20, 2026: Special requests and app audit

Special Inventory metadata is read from its sheet tab. Checkout uses `submitSpecialRequest` separately from `submitOrder`; both accept Borrow/Consume intent but only ordinary orders send receipt emails. Special requests have SR references, their own History section and a separate Special Requests sheet, created automatically on the first request. Verified ACCESS Admin users can mark requests verified or declined with notes. Verification records manual SUS handling only; it does not create a Borrow/Consume transaction or an email. Coordinate any special-item return with SUS. Existing committed special-item orders retain their ordinary returns.

Deploy inventory Apps Script first, preserving the existing deployment settings and branded receipt templates. No setupInventoryV2 call or legacy migration is required. Frontend cache release is mea-app-v36, with caches scoped by application URL. See docs/2026-10-20-app-audit.md for repaired defects, test evidence and remaining limitations.


## October 21, 2026: faster checkout

New clients use one checkout POST with independently idempotent Borrow/Consume and Special Inventory groups. ID-only offline checkout stores the full batch durably; replay removes confirmed groups, retains retryable groups and separates permanent failures. Existing queued single-order payloads and older submitOrder/submitSpecialRequest routes remain supported. Verified members and guests use a current school token; tokens are never stored in pending-order payloads.

The backend reuses workbook handles, roster/catalog/journal/reference snapshots only inside one HTTP invocation. Authorization is fresh for each invocation. Projection rows and references are written in batches. Receipt generation executes synchronously after releasing transaction locks; image blobs are reused for the ordinary receipts. Special requests still never email. Stage timing logs contain operation names/counts and elapsed milliseconds, not account identities or item names.

Deploy the updated backend first, retaining the existing URL and access settings. Inventory GET reports checkoutVersion:1. Then publish frontend cache mea-app-v37. No sheet setup, event migration, trigger installation or secret changes are required. Roll back the frontend first, then Apps Script Version 14 if necessary, retaining all journal data. See docs/2026-10-21-checkout-performance.md.
