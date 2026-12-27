# JAMANVAAR backup operations

## Start with recovery readiness

Open Super Admin → Backups. The restaurant cards include deleted accounts. A restaurant can appear under multiple filters. The separate snapshot totals count files and failed attempts.

1. Look at Failed and Overdue first. Check storage and the scheduled jobs before triggering another snapshot.
2. Choose Timeline. Select the date range and method. Branch results also include restaurant-wide snapshots. Times use the browser's local time.
3. Verify the file and run Test restore. Verification checks the stored bytes and decoding. Test restore runs the operational writes in a transaction and rolls them back. A passing test covers that snapshot only.
4. Under More, choose Compare snapshots, then choose a second snapshot from the same restaurant. Expand a group to see added, modified and removed record IDs. Compare two cloud snapshots with equivalent coverage.

Protected requires verified daily and weekly cloud snapshots for the current periods. The device view shows local coverage separately. Check queued requests, pending sync tasks, and the last check time before concluding that a restaurant snapshot includes all terminal activity.

## Automatic scheduling

- Default day boundary is 03:00 in the restaurant timezone. Weekly runs at the Sunday boundary. Monthly runs at the first boundary of a new month. A missed run catches up with a current copy. The system cannot reconstruct an earlier offline state.
- Daily, weekly and monthly cloud copies are kept for 30, 90 and 365 days. There are no hourly cloud copies of a restaurant. The scheduler checks every 15 minutes and processes up to 50 successful restaurants per frequency per sweep. Under Automatic schedule, edit the fleet default or a restaurant override. Monthly copies can be disabled. The change takes effect on the next sweep.
- POS and POS Admin save an encrypted local copy every hour (kept 48 hours), at day close (7 days) and before a native app update (30 days). They upload a copy to the server once every 24 hours, or when Super Admin asks. Terminal copies have a two-day retention target. The latest verified copy is kept until replaced. Requests stay queued until the terminal acknowledges the requested upload.
- An offline retry saves intent and rebuilds from current local data when online. It does not persist a second transaction database. Keep local storage intact until upload succeeds. The server accepts up to 20 MB per authenticated upload. SQLite recovery and browser business-data copies have different coverage.
- On a connected branch, POS Admin attempts an additional owner backup before a bulk price adjustment, menu CSV or template import, and customer CSV import. If verification fails the operator can cancel or continue without a fresh recovery point.
- Run the Prisma migration 20261227010000_backup_periods and regenerate the client when deploying. JOBS_DISABLED=true pauses background processing. Use one scheduler per deployment. Period keys deduplicate successful scheduled records.

## Troubleshoot a terminal

Open Device backups and select Needs attention. A device can have a queued request and a failed upload at the same time. A terminal reports capture or upload errors on its next successful status check. While disconnected it shows retry timing locally. Keep the app and local data intact. A manual request remains pending across restarts even when the data has not changed.

The sync warning measures continuous time with a nonempty queue. Regular check-ins leave the start time unchanged. It clears when the terminal reports zero pending tasks. An upload over 20 MB needs operator action. Repeated retries cannot reduce the payload size.

Apply 20261227020000_terminal_backup_health after the backup periods migration and regenerate the Prisma client before deploying the API.

## Export and reconcile

Export All includes archived restaurants. Each restaurant gets one result for its newest completed snapshot. An unreadable snapshot is reported without silently substituting an older one. Check manifest.csv before treating the archive as complete. Retry failed exports creates a separate ZIP for exceptions, using the latest available snapshots at retry time. Keep the original ZIP as well.

PDF and CSV reports are readable and may contain personal information. The encrypted download is the original stored object. Keep the matching server key and database backup metadata separately available for recovery. Rehearse recovery in an isolated environment with the matching Backup row, storage object and encryption key. Verify the snapshot before testing it. The UI has no standalone encrypted-file importer.

## Restore safely

Menu only applies menu categories and items, checks category references and leaves orders alone. Operational restore applies eligible synced data and orders under the existing financial safeguards. Review the scope, snapshot time and counts before typing the restaurant name. Both modes create a safety snapshot before writing. Restores upsert matching records and do not remove newer records absent from the snapshot.

Staff credentials, customer balances, inventory balances, billing and gateway history need their authoritative recovery sources. Keep separate database and provider recovery procedures for those systems.

Soft deletion now requires a final snapshot that passes verification. Pause incoming writes before deletion if the final copy must reflect every last edit. Snapshot creation and deletion are separate operations. New final copies are retained for 90 days. Restoring account access is separate from applying snapshot records.

## Deployment notes

- Use a dedicated database role without superuser or BYPASSRLS privileges. The API checks this at startup. No database role changes are part of this update.
- Production requires BACKUP_ENCRYPTION_KEY_B64 containing 32 bytes encoded as base64. Preserve previous keys before any rotation. Configure off-site storage separately.
- BACKUP_SCHEDULE=off disables the scheduled snapshot and restore-test sweeps. The restore sweep checks the latest verified scheduled daily copy for up to three active restaurants per run, skipping a copy that already has a recorded pass or failure. Investigate failures and rerun manually after correction.
- The dashboard compares retained bytes created in two rolling 30-day periods. Retention can reduce the older figure. Set BACKUP_RESTAURANT_LIMIT_BYTES for a per-restaurant warning at 90%. This is a warning threshold, not a storage quota.
- Record-count alerts start after two new cloud snapshots. They flag a drop greater than 30% from at least ten synced entities, orders or users. Review the comparison before restoring anything.
- ZIP jobs run in one API process. Route polling and downloads to the same instance. Files contain unencrypted reports. Use restricted encrypted temporary storage. The process removes archives after 15 minutes. A process crash can leave orphan files, so configure temporary-directory cleanup. Restart interrupted jobs from the dashboard.

## Whole-database backups

Restaurant snapshots leave out logins, billing, customer balances and gateway history. `tooling/deployment/db-backup.sh` covers those: an encrypted copy of the entire database. It only reads the live database.

| Job on the production VM (UTC) | What it does | Kept |
| --- | --- | --- |
| `12 * * * *` hourly | Database dump without kiosk welcome videos, checked by decrypting it and listing its tables | 48 hours |
| `40 21 * * *` daily | Database dump plus `.env`, nginx and compose files | 30 days |
| `30 22 * * 0` restore-test | Restores the newest dump into a throwaway Postgres with no network and compares row counts | Log only |

Files are in `~/backups/db`, the log is `~/backups/db/backup.log`. The scripts are installed in `~/kiosk-backup`. A failure emails the active Platform Owners. If the VM or cron itself stops, no email is sent, so look at the log weekly.

Everything is encrypted with `BACKUP_ENCRYPTION_KEY_B64`. Keep that key outside the server. Without it no backup can be opened. No backup is written when less than 4 GB of disk is free, and the owners are emailed.

## Open a backup on a Windows PC

Put `open-backup.ps1`, `db-backup-helper.cjs` (both in `tooling/deployment`) and the `.enc` file in one folder. Node.js is required. Run this in PowerShell and paste the key when asked:

```powershell
powershell -ExecutionPolicy Bypass -File open-backup.ps1 -File "db-20261227T111201Z.dump.enc"
```

Add `-CheckOnly` to test that the key works without leaving an opened file behind. To look inside, create an empty Postgres database and run `pg_restore --no-owner --no-privileges -d DATABASE_NAME FILE.dump`. The opened file holds customer data. Delete it afterwards.

## Switch to a cloud bucket

With a bucket configured the API looks for every backup there, including older ones. Copy the existing files first, or they are reported as missing.

1. Create a private bucket and a key that can read, write, list and delete objects in that bucket only.
2. Add `BACKUP_S3_BUCKET`, `BACKUP_S3_REGION`, `BACKUP_S3_ENDPOINT`, `BACKUP_S3_ACCESS_KEY_ID` and `BACKUP_S3_SECRET_ACCESS_KEY` to `~/kiosk/.env`. Do not restart yet.
3. Run `~/kiosk-backup/db-backup.sh migrate-objects`. It reads every file back and deletes nothing. It is safe to repeat.
4. Run `cd ~/kiosk && docker compose --profile oracle up -d --no-deps backend`.
5. Run step 3 again to pick up snapshots made in between.
6. In Super Admin, Backups should say the storage is off-site. Verify and restore-test one old and one new snapshot.

If the provider rejects uploads because of checksums, set `AWS_REQUEST_CHECKSUM_CALCULATION=WHEN_REQUIRED` and repeat step 4.

## Rebuild after losing the whole server

You need the encryption key, the newest `db-*.dump.enc` and `config-*.tar.gz.enc`, and access to the repository.

1. On a new server with Docker, clone the repository to `~/kiosk` and run `docker build -f cloud/api/Dockerfile -t kiosk-backend:latest .`
2. `export BACKUP_ENCRYPTION_KEY_B64=...` then `tooling/deployment/db-backup.sh decrypt config-FILE | tar xzf - -C ~/kiosk`
3. `docker compose --profile oracle up -d db` and wait until it is healthy.
4. `tooling/deployment/db-backup.sh decrypt db-FILE | docker exec -i kiosk_db pg_restore -U postgres -d jamanvaar --exit-on-error`
5. Start `backend`, then the other apps. Point DNS at the new server, issue the certificate with certbot, then start `proxy`. The restored nginx file also contains the other sites on the current VM. Remove their blocks if those sites are not on the new server.
6. An hourly dump has no kiosk welcome videos. If any restaurant uses them, load that one table from the newest daily dump.
7. Check `/api/v1/health`, sign in, and restore-test one snapshot.

## Replace a dead POS computer

1. In Super Admin, Devices, revoke the dead computer. It counts towards the plan's device limit until then.
2. Issue a new POS activation key for the same branch.
3. On the new computer, sign in with the Restaurant ID and owner password, enter the key, then use the usual staff PIN.

Orders, menu, tables and staff come back from the cloud. Sales made offline that never reached the cloud are lost with the computer. The dead computer's own recovery copy is stored, but no screen can load it onto a replacement yet.

The dead computer's cash shift stays open and blocks the branch's day close. On another POS, open Close Business Day, Step 2, and choose "That computer cannot be used". A manager enters the counted cash and the reason.
