# Backup and disaster recovery: delivery report

27 December 2026, updated the same evening. Production: `system.kelviontech.in`. API at commit `d58dab55`, web apps at `d9346fe5`.

**Not production-ready yet.** Backups are automatic, encrypted and proven to restore, but every scheduled copy is still on the same server as the data. One manual encrypted copy is on the owner's laptop. Off-site storage needs a cloud account.

"Rehearsal" means an isolated copy rebuilt from production backups on a network with no internet. "Test system" means the local browser test setup with a disposable database. Live restaurants were never used for deletion or restore tests.

## Status

| # | Item | Status | Evidence |
| --- | --- | --- | --- |
| 1 | Deployment | PASSED | API, Super Admin, POS and Restaurant Admin web apps live since 09:40 UTC, no API errors since |
| 1 | New .exe and .apk installers | BLOCKED | Needs the signing machine and keys |
| 2 | Database migrations | PASSED | 112 of 112 applied, new columns and indexes present, existing data intact |
| 3 | Off-site storage | BLOCKED | No cloud account. The full switch passed in the rehearsal against an S3-compatible server: 647 of 647 existing backups copied with matching checksums |
| 4 | Encryption | PASSED | AES-256-GCM with a 32-byte key, required in production. Oldest and newest backups both open |
| 4 | Copy of the key outside the server | BLOCKED | Only the owner can store it safely |
| 5 | Restricted database role, tenant isolation | PASSED | App role is not superuser and cannot bypass row-level security. With no tenant set it sees 0 rows. An owner opening another restaurant's backup gets 404, read-only staff get 403 |
| 5 | Separate migration and app logins | NOT IMPLEMENTED | Both use the app role |
| 6 | Scheduler | PASSED | One API instance. Period keys stop duplicates |
| 7 | Daily, weekly, monthly and hourly copies | PASSED | All four created and verified in production |
| 8 | Device backup, remote request, offline retry | PASSED | Test system, real browsers, 12 of 12 |
| 8 | The same on real restaurant devices | BLOCKED | No live terminal has loaded the new version yet |
| 8 | Backup at shift close | PASSED | Uploaded 0.2 s after closing, with the closed shift inside |
| 8 | Backup at day close | PASSED | Closed with no internet, uploaded 0.6 s after reconnecting |
| 8 | Backup before customer, menu CSV and template imports and bulk price changes | PASSED | A verified copy without the change is saved first. If the copy fails and the owner cancels, nothing is imported |
| 9 | Recovery tests | See below | |
| 10 | Screenshots of the three apps | PASSED | Test system. Git ignores images here, so they are on the owner's laptop in `docs/reports/backup-recovery-qa-2026-12-27/evidence` |
| 11 | Alerts in Super Admin | PASSED | Existing API tests |
| 11 | Email when a database backup fails | PASSED | Two real alerts were delivered to the owner (caused by a script bug, since fixed) |
| 11 | Email for restaurant backup problems | DEPLOYED | Tests pass. No real problem has triggered it yet |
| - | Whole-database backups | PASSED | The first scheduled run succeeded. A restore test matched the live row counts. A copy on the owner's PC was opened with the key and loaded into Postgres there |
| - | Point-in-time recovery | NOT IMPLEMENTED | Hourly dumps are used instead |
| - | Immutable or second-region copies | NOT IMPLEMENTED | Decide after the first bucket exists |
| - | Resumable uploads above 20 MB | NOT IMPLEMENTED | The largest restaurant's snapshot is far below the limit today |

## Recovery tests

| Scenario | Result |
| --- | --- |
| Whole server lost | PASSED in rehearsal. Database restored in 8.5 s and API serving in 17 s, with images already built. 68 of 68 tables |
| Database lost | PASSED. Same test |
| One restaurant's data wiped | PASSED. 185 of 185 orders with the same total value, 88 dishes, 10 tables and the payment ledger back in 2 s |
| Corrupted backup, missing backup file | PASSED. Both are detected and refused |
| Restore tests of hourly, daily, weekly and monthly copies | PASSED |
| Restaurant deletion | PASSED. A verified final snapshot is kept for 90 days |
| POS computer destroyed, replacement installed | PARTLY. Selling again 12 s after activation starts, with 3 of 3 synced sales. A sale made offline just before the power cut was lost |
| Internet outage and reconnection | PASSED |
| Restaurant Admin computer destroyed | NOT TESTED |

A restaurant snapshot does not bring back customers, staff, shifts, cash movements or stock balances. Those come from the whole-database backup.

## Expected loss and downtime

| Event | Data lost | Time to recover |
| --- | --- | --- |
| POS computer dies | Sales not yet synced (normally seconds, or the whole outage if offline) | Minutes |
| Server dies, bucket configured | Up to 1 hour | Not measured end to end. Data restore is under a minute. A new server, image builds and DNS come on top |
| Server dies today | Everything after the laptop copy of 09:57 UTC | As above |

## Cost

Estimated storage is under 1 GB. Cloudflare R2 includes 10 GB a month free, so the expected cost is zero. Above that it is $0.015 per GB a month. R2 has no object versioning. AWS S3 has versioning and object lock but no permanent free allowance was checked.

## Found along the way

1. Four settings in the brief (`BACKUP_SCHEDULE`, `JOBS_DISABLED`, `BACKUP_REQUIRE_ENCRYPTION`, `BACKUP_S3_FORCE_PATH_STYLE`) and `BACKUP_RESTAURANT_LIMIT_BYTES` were never passed to the API by `docker-compose.yml`. The defaults were safe. Fixed and live.
2. Switching to a bucket without copying the old files makes every existing backup look missing. The copy step is built and tested.
3. The recovery copy a POS uploads cannot be loaded onto a new computer from any screen. The storage engine supports it. The missing part is an owner-approved restore step during activation.
4. ZIP exports left behind by a crash were never deleted. Fixed and live.
5. A dead computer counts towards the plan's device limit until it is revoked.
6. `AuditLog` and `PlatformNotification` have no row-level security. Only application filters protect them.
7. Super Admin invitation emails link to `localhost`, because `PLATFORM_FRONTEND_URL` is not set.
8. **A dead POS can stop the branch closing its day.** Its cash shift stayed open, day close needs every shift counted, and the shift screen only shows the current computer's own shift. Fixed: a manager can close it from another POS with a counted amount and a reason.
9. Closing a shift on a POS with no printer set up throws an error after the shift is closed, so the dialog stayed open without a confirmation. Fixed.
10. Kiosk welcome videos (commit `0fef5fbc`): the new table has no row-level security, unlike `MenuImage`. The proxy accepts 25 MB per request, so videos above about 18 MB will fail although the app allows 40 MB. Videos are stored in the database, so every daily dump carries them. Open.
11. The same commit let a restaurant use a welcome design it has no access to. Fixed and live.

## Offline sales: what would prevent the loss

A recovery copy cannot help, because a POS with no internet cannot upload one either. The sale has to exist on a second machine inside the shop. The repository already has one: Branch Core (`packages/branch-core`). It was never packaged.

Test on 27 December, isolated: internet cut, sale made, POS killed, internet restored. The sale was on the second machine in 0.3 s and reached the cloud by itself 9 s after the internet returned.

That run used a temporary patched copy. Before Branch Core can ship:

- Its CORS answer must allow credentials. Every current app is refused today.
- A terminal it does not know yet must not sign itself out. Today a refused POS resets.
- It needs an installer, automatic start, and pairing during POS setup.
- It only works with the installed apps. The web version's login is a cookie for the cloud address.

## Roll back the 27 December deploy

The migrations only add columns, so the previous version is expected to run on the current database. This was not tested.

```bash
cd ~/kiosk
for s in backend:backend frontend:frontend pos:pos pos-admin:pos_admin; do docker tag kiosk-rollback-1227:${s#*:} kiosk-${s%%:*}:latest; done
docker compose --profile oracle up -d --no-deps backend frontend pos pos-admin
```

Never recreate `kiosk_proxy` for this. It also serves four other sites. Server rebuild, bucket switch and POS replacement steps are in `docs/backup-recovery-operations.md`.
