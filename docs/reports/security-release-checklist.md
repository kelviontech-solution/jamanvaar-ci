# JAMANVAAR security release checks

Run on a staging copy first. Use isolated test restaurants, a test mailbox and payment sandbox. Keep test results, timestamps and deployment version. Exclude credentials and customer records from reports.

## Before deployment

- Inject production credentials through the deployment secret store. Keep the existing backup key available for all retained archives. Store a protected recovery copy separately. Avoid changing keys without a tested migration.
- With the intended API environment already loaded, run `node tooling/dev/production-readiness.mjs` from the checkout. The command checks configuration without contacting services or printing values. Resolve each finding before rollout.
- Confirm that the runtime database role is distinct from migrations, lacks superuser and BYPASSRLS rights, and that tenant policies are enabled on the deployed schema. Verify the API starts in production mode with that role.
- Deploy matching API and client builds. Validate each web image using `nginx -t`. Check effective browser policies through the deployed reverse proxy. Keep an old kiosk profile available for upgrade tests. Never clear site data with unsettled payments.

## Acceptance checks

- Use two isolated fixture restaurants and branches. Compare the expected records for each role against ordinary UI lists, exports and backup summaries. Verify access changes sign the affected team member out.
- Confirm owner and platform sign-in messages reach the test mailbox once per interactive login. Check role, password and disable notifications. Confirm no new sign-in message on token refresh.
- Verify POS and Captain resume the correct employee after a restart and request sign-in after logout. On the kiosk, confirm activation, offline reopening and sandbox payment reconciliation after reload. Confirm the payment produces exactly one kitchen ticket.
- Test QR page, menu, checkout and payment provider loading. Check admin deep links and kiosk printing. Confirm valid support attachments upload and download.
- Take a verified snapshot containing fixture CRM, inventory, staff, orders and payments. Confirm a copy exists in an independent storage account. Run a restore test into an isolated target using only that copy. Compare module counts and totals and record the recovery time. Never overwrite live data during this test.
- Verify device disk encryption for offline SQLite databases. SQLite values, record payloads and command results are encrypted. Schema, indexes, row identifiers and ordering metadata remain visible. Keep the IndexedDB key store and the SQLite files together. Keep device profiles restricted to authorized staff.
- If any release check fails, pause rollout. Keep the last working backup, device profile and queued sales intact. Check storage format compatibility before reverting the app.

## Transaction storage rollout

- Export a protected recovery snapshot first. Verify it on an isolated replacement profile and record the last synced sale. Do not send keys or customer data in tickets.
- Close all windows of the old version before updating. Roll out to one test terminal per app, including an existing branch profile with pending sales. Allow time and free space for the first migration. The first successful migration changes the storage format.
- Confirm the latest sale, open tables, pending payments and command replay after a restart. Check both online and offline operation. An error opening protected data must stop the app. Do not clear storage, recreate the device identity or reinstall over the only copy.
- Never open migrated files with an older client. Roll back only into an isolated profile from the verified pre-upgrade snapshot and reconcile subsequent sales before switching back. Older unscoped browser storage and previous exports may still contain historical records. Retire them only after successful reconciliation under the retention policy.
- From the repository root, run `node tooling/dev/check-transaction-storage.mjs` with Playwright Chromium or set `JV_BROWSER=msedge` for Edge. This uses a temporary profile. The local SMTP and object transfer tests use loopback only and do not establish production delivery.

## Local verification completed on this checkout

- Dedicated local PostgreSQL test database. The runtime test role had neither superuser nor BYPASSRLS. All 48 public-schema relations with row-level security enabled also forced it. This count does not establish the coverage of every possible data model.
- The database integration run passed 71 cases covering tenant isolation, platform reads, access roles, ticket attachments and backup recovery. The restore suite exercised safety snapshots and a confirmed restore on test records.
- The local storage run passed 73 cases including migration rollback, replay and restoration using a different encryption key. SQLite encryption protects payloads. It does not replace OS-level disk protection or make browser data inaccessible to scripts running within a signed-in app.
- A separate integration run sent two test messages to a loopback SMTP sink and recovered a synthetic encrypted backup through a loopback S3-compatible endpoint. The fixtures make no external delivery or availability guarantee.
- Reproduce the offline Edge check from the repository root by setting `JV_BROWSER=msedge` and running `node tooling/dev/check-offline-terminal.mjs pos`. Repeat with `pos-admin`, `captain`, `kds` and `kiosk-user`. Each run builds an app in a temporary directory, uses a disposable profile, waits for the service worker and compares a fixture after an offline reload. This is a startup check, not a complete live shift or payment test.
