# Backups and the encryption key: owner's guide

This guide explains what is backed up, what the encryption key does, and what to do when something goes wrong. The key itself is not written here, and must never be written in any file in this project.

## The key in one minute

- Every backup is locked before it is saved. The key is the only thing that opens it.
- It is one line of 44 letters and symbols. Its name on the server is `BACKUP_ENCRYPTION_KEY_B64`, in the file `~/kiosk/.env`.
- It is not a login. Nobody can enter the server or Super Admin with it.
- There is one key. The same key opens every backup, old and new.

| If this happens | Result |
| --- | --- |
| The server dies and you have the key and a backup file | You can bring everything back |
| The server dies and you do not have the key | No backup can be opened, by anyone |
| Someone steals only the key | They still need a backup file. Plan a new key |
| Someone steals a backup file and the key | They can read customer data and all server passwords. Change the key and the passwords |

**Never edit or replace the key in `.env` yourself.** Backups made with the old key can only be opened with the old key.

## Save the key (do this first)

1. Open PowerShell on your PC and run:

   ```powershell
   ssh om "sed -n 's/^BACKUP_ENCRYPTION_KEY_B64=//p' ~/kiosk/.env" | Set-Clipboard
   ```

   This copies the existing key to your clipboard. It does not create a new key or change anything on the server.
2. Paste it into a password manager. Keep a second copy somewhere else, for example printed and locked away.
3. Do not send it by chat or email, and do not save it in the backup folder.
4. Copy some other text, so the key does not stay in your clipboard.

## What is backed up

| Backup | What is inside | When (India time) | Kept |
| --- | --- | --- | --- |
| Whole database, hourly | Everything except kiosk welcome videos | Every hour at :42 | 48 hours |
| Whole database, daily | Everything, plus the server settings | 3:10 am | 30 days |
| Each restaurant, hourly | Orders, menu, tables, settings | Every hour | 48 hours |
| Each restaurant, daily | Same | After 3 am | 30 days |
| Each restaurant, weekly | Same | Sunday after 3 am | 90 days |
| Each restaurant, monthly | Same | 1st of the month after 3 am | 1 year |
| POS and Restaurant Admin computers | That computer's own data | Every 5 or 15 minutes if something changed, and at shift and day close | About 2 days |

Restaurant backups do not contain logins, billing, customer points or stock balances. Those are in the whole-database backup.

Every Monday at 4:00 am the server restores its newest database backup into a temporary database and checks it.

## Where the backups are

- **On the server:** `~/backups/db` for the whole database. Restaurant backups are listed in Super Admin, under Backups & Recovery.
- **On your PC:** `C:\Users\Mihir Darji\JAMANVAAR-offsite-backups`. These were copied by hand on 27 December 2026 and do not update.
- **In the cloud:** not set up yet. Until it is, losing the server means losing every backup made after the copy on your PC.

To copy the newest database backup to your PC:

```powershell
cd "C:\Users\Mihir Darji\JAMANVAAR-offsite-backups"
$f = ssh om "ls -1t ~/backups/db/daily/db-*.enc | head -1"
scp "om:$f" .
```

## Check that your key works

Do this once after saving the key, and again every few months.

```powershell
cd "C:\Users\Mihir Darji\JAMANVAAR-offsite-backups"
powershell -ExecutionPolicy Bypass -File open-backup.ps1 -File "db-20261227T111201Z.dump.enc" -CheckOnly
```

Paste the key when asked. You will not see it as you paste. The answer is either "OK: the key opens this backup" or "wrong key, or the file is damaged". Nothing is left on your PC.

## Open a backup

Run the same command without `-CheckOnly`. It creates an opened copy next to the locked file:

- `db-....dump` is the database. Load it into an empty Postgres database:

  ```powershell
  & "C:\Program Files\PostgreSQL\18\bin\createdb.exe" -U postgres backup_check
  & "C:\Program Files\PostgreSQL\18\bin\pg_restore.exe" -U postgres --no-owner --no-privileges -d backup_check "db-20261227T111201Z.dump"
  ```

- `config-....tar.gz` holds the server settings, including every password.

The opened files are not locked. Delete them when you are finished.

## What to do when something goes wrong

**A restaurant lost or damaged its data.** In Super Admin, open Backups & Recovery and choose the restaurant's Timeline. Verify the backup, run Test restore, then restore it. A safety copy of the current data is made first. You do not need the key, because the server has it.

**A POS computer died.** In Super Admin, open Devices and revoke the old computer. Create a new POS key for the same branch and set up the new computer. Synced orders, menu, tables and staff come back. Sales made without internet that never synced are lost.

If the dead computer's cash shift is still open, use another POS: Close Business Day, Step 2, then "That computer cannot be used". A manager enters the counted cash and the reason.

**The whole server died.** You need the key, the newest `db-*.dump.enc` and `config-*.tar.gz.enc`, and GitHub access. The steps are in `docs/backup-recovery-operations.md`, under "Rebuild after losing the whole server".

**You get an email titled "JAMANVAAR: database backup problem".** A database backup failed. Look at the last lines of the log:

```powershell
ssh om "tail -20 ~/backups/db/backup.log"
```

**You lost the key but the server still works.** Run the command in "Save the key" again.

**The key was leaked.** Ask your developer for a new key. Keep the old one for as long as you keep old backups.

## Next step: copies outside the server

1. Create a Cloudflare account, open R2, and create a private bucket.
2. Create an R2 API token with Object Read & Write permission for that bucket only.
3. Run `ssh om`, then `nano ~/kiosk/.env`, and fill in the lines that already exist:

   | Line | Value |
   | --- | --- |
   | `BACKUP_S3_ENDPOINT` | `https://ACCOUNT_ID.r2.cloudflarestorage.com` |
   | `BACKUP_S3_REGION` | `auto` |
   | `BACKUP_S3_BUCKET` | The bucket name |
   | `BACKUP_S3_ACCESS_KEY_ID` | From the token |
   | `BACKUP_S3_SECRET_ACCESS_KEY` | From the token |

4. **Do not restart anything yet.** The existing backups must be copied to the bucket first, or they will look missing. The steps are in `docs/backup-recovery-operations.md`, under "Switch to a cloud bucket".
