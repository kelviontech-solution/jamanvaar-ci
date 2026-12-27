# Backups and the encryption key: the complete guide

Which backup is which, how the automatic ones work, and what to do when something goes wrong. The key itself is not written here. Never write it in any file in this project.

Commands marked **PowerShell** run on your PC. Commands marked **server** run after you type `ssh om`.

## Short answers

- **How many keys are there? One.** The same key opens the copies on your laptop and the backups on the server.
- **Do backups happen by themselves? On the server, yes.** Every hour and every night.
- **Do the copies on your laptop update by themselves? No.** You copy them by hand.
- **Is there a copy anywhere else? No.** A cloud copy is not set up yet. If the server is lost, you have only what is on your laptop.

## Which backup is which

| Backup | Where it is | What is inside | When (India time) | Kept |
| --- | --- | --- | --- | --- |
| Hourly database | Server, `~/backups/db/hourly` | Everything except kiosk welcome videos | Every hour at :42 | 48 hours |
| Daily database | Server, `~/backups/db/daily` | Everything | 3:10 am | 30 days |
| Server settings | Server, `~/backups/db/daily` (`config-...`) | `.env` with every password, web server and Docker settings | 3:10 am | 30 days |
| Laptop copies | `C:\Users\Mihir Darji\JAMANVAAR-offsite-backups` | Whatever you copied | When you copy | Until you delete |
| One restaurant | Server, shown in Super Admin | That restaurant's orders, menu, tables, settings | Daily after 3 am, weekly, monthly | 30 days, 90 days, 1 year |
| POS and Restaurant Admin, local copy | On that computer | Everything that computer holds | Every hour, at day close, and before an app update | 48 hours. Day close: 7 days. Before update: 30 days |
| POS and Restaurant Admin, server copy | Server | That computer's own data | Once every 24 hours, or when asked from Super Admin | 2 days. The newest is kept |

Restaurant backups do **not** contain logins, billing, customer points or stock balances. Only the database backups contain everything.

## How the automatic backups work

The server has a timer (called cron) that runs one script, `~/kiosk-backup/db-backup.sh`.

1. It reads the whole database. It never changes it, and nobody is interrupted.
2. It locks the copy with your key as it writes it.
3. It opens the new file again and checks that the tables are inside.
4. It deletes files older than the "Kept" time. The newest one is always kept.
5. If anything fails, it emails the Platform Owner with the subject **JAMANVAAR: database backup problem**.

Every Monday at 4:00 am it restores the newest backup into a temporary database and checks it.

It will not write a backup when less than 4 GB of disk is free. It emails you instead.

**No email does not prove all is well.** If the whole server or its timer stops, nothing can send one. Look once a week (**PowerShell**):

```powershell
ssh om "tail -5 ~/backups/db/backup.log"
```

You want a recent line that says `OK`. The times in the log are UTC: add 5 hours 30 minutes. `off-site: NO` means no cloud copy.

A local copy lives inside the app on that computer. If the computer dies or its browser data is cleared, the local copy goes too. To keep one elsewhere, open the backup panel on the POS or Restaurant Admin, choose **Export a local recovery file**, set a passphrase and download it. The file opens only with that passphrase, not with the server key.

Sales and orders are sent to the server continuously while the computer is online. These copies are extra.

## Backup emails

Platform Owners and Super Admins get:

| Email | When |
| --- | --- |
| Daily backup report, one line for each restaurant | Once a day after 8 am |
| Backups need attention | At the next check for a critical problem. Warnings are grouped, at most hourly |
| Backup recovery confirmed | When a problem clears |
| Platform database job failed | When the hourly or daily database backup fails |

A successful backup sends nothing.

## The key

It is one line of 44 characters, stored on the server in `~/kiosk/.env` as `BACKUP_ENCRYPTION_KEY_B64`. It is not a login. It only opens backups.

### Save it (do this first)

**PowerShell:**

```powershell
ssh om "sed -n 's/^BACKUP_ENCRYPTION_KEY_B64=//p' ~/kiosk/.env" | Set-Clipboard
```

This copies the existing key to your clipboard. It does not make a new key and changes nothing on the server.

1. Paste it into a password manager.
2. Keep a second copy elsewhere, for example printed and locked away.
3. Do not send it by chat or email. Do not save it in the backup folder.
4. Copy some other text so the key leaves the clipboard. If Windows clipboard history is on (Win+V), delete it there too.

| If this happens | Result |
| --- | --- |
| Server dies, you have the key and a backup file | You can bring everything back |
| Server dies and you do not have the key | No backup can be opened, by anyone |
| Someone gets a backup file and the key | They can read customer data and all server passwords |

**Never edit the key in `.env`.** Old backups open only with the old key.

## The copies on your laptop

The folder `C:\Users\Mihir Darji\JAMANVAAR-offsite-backups` holds:

| File | What it is |
| --- | --- |
| `db-DATE.dump.enc` | A database backup, locked |
| `config-DATE.tar.gz.enc` | The server settings, locked |
| `open-backup.ps1` | The program that opens them |
| `db-backup-helper.cjs` | Used by that program. Keep it in the same folder |

The date in a name is UTC: `20261227T111201Z` means 27 December 2026, 11:12 UTC, which is 4:42 pm in India. Your PC needs Node.js to open them.

### Check that your key opens a backup

**PowerShell:**

```powershell
cd "C:\Users\Mihir Darji\JAMANVAAR-offsite-backups"
powershell -ExecutionPolicy Bypass -File open-backup.ps1 -File "db-20261227T111201Z.dump.enc" -CheckOnly
```

Paste the key when asked. You will not see it. The answer is `OK: the key opens this backup`, or `wrong key, or the file is damaged`. Nothing is left on your PC. Do this now, and again every few months.

### Open a backup and look inside

Run the same command without `-CheckOnly`. It writes `db-20261227T111201Z.dump` next to the locked file. To read it, load it into a separate database on your PC. It asks for your local Postgres password:

```powershell
$pg = "C:\Program Files\PostgreSQL\18\bin"
& "$pg\createdb.exe" -U postgres backup_check
& "$pg\pg_restore.exe" -U postgres --no-owner --no-privileges -d backup_check "db-20261227T111201Z.dump"
& "$pg\psql.exe" -U postgres -d backup_check -c 'select name from \"Restaurant\"'
```

A `config-...` file opens into a `.tar.gz`. Unpack it with:

```powershell
mkdir settings
tar -xzf "config-20261227T095715Z.tar.gz" -C settings
```

**When you finish, delete the opened files.** They are not locked and hold customer data and passwords.

```powershell
& "$pg\dropdb.exe" -U postgres backup_check
Remove-Item *.dump, *.tar.gz
Remove-Item settings -Recurse
```

### Take fresh copies

Do this every week, and before anything risky.

**PowerShell:**

```powershell
cd "C:\Users\Mihir Darji\JAMANVAAR-offsite-backups"
$db = ssh om "ls -1t ~/backups/db/hourly/db-*.enc ~/backups/db/daily/db-*.enc | head -1"
$cfg = ssh om "ls -1t ~/backups/db/daily/config-*.enc | head -1"
scp "om:$db" "om:$cfg" .
```

The newest hourly file has no kiosk welcome videos. If a restaurant uses them, also copy the newest daily `db-` file.

## The backups on the server

**See them**, newest first (**PowerShell**):

```powershell
ssh om "ls -lht ~/backups/db/hourly | head"
ssh om "ls -lht ~/backups/db/daily | head"
```

**Copy one to your PC.** Use its name from the list:

```powershell
cd "C:\Users\Mihir Darji\JAMANVAAR-offsite-backups"
scp "om:~/backups/db/hourly/db-DATE.dump.enc" .
```

Then check or open it as above.

**Open one on the server.** The server already has the key, so it asks for nothing:

```bash
~/kiosk-backup/db-backup.sh decrypt ~/backups/db/hourly/db-DATE.dump.enc > /tmp/opened.dump
```

Delete `/tmp/opened.dump` afterwards.

**Take one now** (server):

```bash
~/kiosk-backup/db-backup.sh hourly
```

## When something goes wrong

### A restaurant lost or damaged its own data

Use this first. It touches only that restaurant, and you do not need the key.

1. In Super Admin, open **Backups & Recovery** and choose the restaurant's **Timeline**.
2. Pick a backup from before the problem. Press **Verify**, then **Test restore**.
3. Press **Preview restore**, read it, then **Restore**. A safety copy of today's data is made first.

It does not bring back logins, billing, customer points or stock balances. It also does not remove records created after the backup.

### A POS computer died

1. In Super Admin, open **Devices** and revoke the dead computer.
2. Make a new POS key for the same branch.
3. Set up the new computer with the Restaurant ID, owner password and that key.

Synced orders, menu, tables and staff come back. Sales made without internet that never reached the server are lost. If the dead computer's cash shift is still open, on another POS open **Close Business Day**, Step 2, **That computer cannot be used**.

### The whole database is damaged, but the server works

For example, a bad update wiped data for many restaurants. This puts the whole database back to the time of one backup. **Everything done after that time disappears, for every restaurant.** If only one restaurant is affected, use the section above. Get a developer if you can.

Server:

```bash
cd ~/kiosk
ls -lht ~/backups/db/hourly ~/backups/db/daily     # choose a file from BEFORE the problem
~/kiosk-backup/db-backup.sh hourly                 # save the damaged state too
docker compose --profile oracle stop backend
docker exec kiosk_db psql -U postgres -d postgres -c 'ALTER DATABASE jamanvaar RENAME TO jamanvaar_before_rollback'
docker exec kiosk_db psql -U postgres -d postgres -c 'CREATE DATABASE jamanvaar OWNER jamanvaar_app'
~/kiosk-backup/db-backup.sh decrypt ~/backups/db/hourly/db-DATE.dump.enc | docker exec -i kiosk_db pg_restore -U postgres -d jamanvaar --exit-on-error
docker compose --profile oracle start backend
curl -s http://127.0.0.1:8010/api/v1/health
```

If you chose an hourly file and a restaurant uses kiosk welcome videos, add them from the newest daily file made before the problem:

```bash
~/kiosk-backup/db-backup.sh decrypt ~/backups/db/daily/db-DATE.dump.enc | docker exec -i kiosk_db pg_restore -U postgres -d jamanvaar --data-only -t KioskWelcomeVideo --exit-on-error
```

The old database is kept as `jamanvaar_before_rollback`. **To undo the rollback:**

```bash
docker compose --profile oracle stop backend
docker exec kiosk_db psql -U postgres -d postgres -c 'ALTER DATABASE jamanvaar RENAME TO jamanvaar_rolled_back'
docker exec kiosk_db psql -U postgres -d postgres -c 'ALTER DATABASE jamanvaar_before_rollback RENAME TO jamanvaar'
docker compose --profile oracle start backend
```

The restore and rename commands were rehearsed in a temporary database on 27 December 2026. Stopping and starting the live API was not part of the rehearsal.

### The whole server is gone

You need the key, the newest `db-` and `config-` files from your laptop, your GitHub access, and access to your domain's DNS.

1. Get a new Ubuntu server with Docker. Clone the code: `git clone https://github.com/om7867/kiosk.git ~/kiosk && cd ~/kiosk`
2. From your PC, copy both files to it with `scp`.
3. On the new server:

   ```bash
   docker build -f cloud/api/Dockerfile -t kiosk-backend:latest .
   read -rs BACKUP_ENCRYPTION_KEY_B64 && export BACKUP_ENCRYPTION_KEY_B64      # paste the key, press Enter
   tooling/deployment/db-backup.sh decrypt ~/config-DATE.tar.gz.enc | tar xzf - -C ~/kiosk
   docker compose --profile oracle up -d db
   ```

4. Wait until `docker ps` shows the database as healthy, then:

   ```bash
   tooling/deployment/db-backup.sh decrypt ~/db-DATE.dump.enc | docker exec -i kiosk_db pg_restore -U postgres -d jamanvaar --exit-on-error
   docker compose --profile oracle up -d --build backend pos pos-admin captain kds kiosk-user qr-guest frontend
   ```

5. Point the domain at the new server, issue the HTTPS certificate with certbot, then start the `proxy`. The restored web server file also lists your other websites. Remove those blocks if they are not on the new server.
6. Set up the backup timer again, then check sign-in and one restaurant's orders.

This full rebuild has **never been rehearsed**. Ask a developer to do it with you.

### You get the email "JAMANVAAR: database backup problem"

```powershell
ssh om "tail -20 ~/backups/db/backup.log"
```

Look for the `FAILED` line and the line before it. Then take a backup by hand (`~/kiosk-backup/db-backup.sh hourly` on the server) and check that it says `OK`.

Emails of 27 December 2026 with `(decrypt)` in the subject were caused by testing. Your backups were fine.

### Other cases

| Problem | What to do |
| --- | --- |
| You lost the key, server still works | Run the command in "Save it" again |
| The key leaked | Ask a developer for a new key. Keep the old one as long as you keep old backups. Change the passwords too |
| `ssh om` stops working | Your PC's SSH key or the Oracle account is the way in. Keep both safe, and get help from a developer |
| You changed laptops | Copy the backup folder, install Node.js, set up SSH again |

## Still not protected: a copy outside the server

If the server is lost today, everything after your last laptop copy is gone. To fix this:

1. Create a Cloudflare account, open R2, create a private bucket.
2. Create an API token with Object Read & Write for that bucket only.
3. On the server, run `nano ~/kiosk/.env` and fill the existing lines `BACKUP_S3_ENDPOINT` (`https://ACCOUNT_ID.r2.cloudflarestorage.com`), `BACKUP_S3_REGION` (`auto`), `BACKUP_S3_BUCKET`, `BACKUP_S3_ACCESS_KEY_ID`, `BACKUP_S3_SECRET_ACCESS_KEY`.
4. Add `BACKUP_KEEP_LOCAL_MIRROR=true` to keep a second copy of new restaurant backups on the server's disk.
5. **Do not restart yet.** Follow "Switch to a cloud bucket" in [backup-recovery-operations.md](./backup-recovery-operations.md), or old backups will show as missing.

Cloudflare may ask for a payment card. Check the current free allowance and prices before you agree.
