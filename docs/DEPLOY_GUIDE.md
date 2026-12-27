# How to deploy JAMANVAAR yourself

A deploy puts what is on GitHub `main` onto the live server: the API and the seven web apps. Run the commands in PowerShell on your PC.

## The short version

```powershell
ssh om "cd ~/kiosk && git fetch -q && git show origin/main:tooling/deployment/deploy.sh > ~/deploy.sh && bash ~/deploy.sh"
```

It takes about 15 minutes. It is finished when you see a line starting with `ALL_DONE`. A line starting with `FAILED` says what went wrong.

If your connection drops, the deploy keeps running. To watch it again:

```powershell
ssh om "tail -f ~/deploy-latest.log"
```

Press Ctrl+C to stop watching.

## The whole routine

Deploy outside busy hours. Each app restarts once.

**1. Get your friend's changes.**

```powershell
cd "C:\Users\Mihir Darji\Desktop\Resources\product\kiosk"
git pull --rebase --autostash
npm install
```

If Git reports a conflict, stop and get help. Do not deploy.

**2. Run the checks.**

```powershell
npm run typecheck
npm test
```

The server tests need a test database: `npm run test:cloud-api` with `TEST_DATABASE_URL` set to a database whose name contains `test`. Never point it at a real one.

If anything fails, do not deploy.

**3. Save your own changes.** Skip this if you changed nothing.

```powershell
git status
git add path\to\each\file\you\changed
git commit -m "Say what you changed"
git push
```

Add files by name. Never add `.env`, a key, or an opened backup.

**4. Deploy** with the command in "The short version".

**5. Check it.** Open https://system.kelviontech.in, sign in, and open the POS and the kitchen screen. Then refresh the browser on each restaurant computer.

## What the deploy does

1. Backs up the database. No backup, no deploy.
2. Keeps a copy of the programs that are running now.
3. Updates the code, keeping the server's own settings for your other websites.
4. Builds everything while the old version keeps running. If a build fails, nothing changes.
5. Starts the new API, then each app. If one does not answer, the old ones come back.
6. Updates the hourly backup script.

## Other commands

| What you want | Command |
| --- | --- |
| Which version is live | `ssh om "cat ~/.deployed_commit"` |
| Build again when nothing is new | `ssh om "bash ~/deploy.sh --rebuild"` |
| Go back to the previous version | `ssh om "bash ~/deploy.sh rollback"` |
| Are all programs running | `ssh om "docker ps"` |
| API errors | `ssh om "docker logs --tail 50 kiosk_backend"` |
| Free disk space | `ssh om "df -h /"` (a deploy needs 6 GB free) |

`rollback` puts back the old programs. It does not undo database changes or restore data. For data, see [the backup guide](./BACKUP_AND_ENCRYPTION_KEY_GUIDE.md). After a rollback, fix the problem and push the fix before you deploy again.

## What this does not do

- **Windows and Android apps.** Installed `.exe` and `.apk` apps change only when you build and publish new installers. See [the release hosting guide](./deployment/RELEASE_HOSTING.md).
- **New settings.** If an update needs a new line in the server's `.env`, add it by hand first.
- **New services, or changes to the database or proxy containers** in `docker-compose.yml`. Ask a developer.
- **Full disk.** Old build files pile up. If less than 6 GB is free, ask a developer before deleting anything: other websites run on the same server.
