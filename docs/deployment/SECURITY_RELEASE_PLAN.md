# Security release and rollback plan — 28 December 2026

**Status: approved release deployed; recorded live smoke checks passed.** See [the deployment report](../reports/PRODUCTION_DEPLOYMENT_2026-12-28.md) for final image identities, the QR header-only correction and coverage limits. Unit tests and all five browser pilots verify encrypted bodies, complete protected pre-migration snapshots, replay-safe recovery, restart and refusal to generate a replacement for a missing key. Production terminal bundles now contain the reviewed implementation; existing physical terminals were not accessed or reset.

The user required approval after release gates passed and before production deployment. That approval was received before application replacement. Infrastructure backup and privilege configuration had already been separately verified without application restarts.

## Release gates

1. Resolve transaction-storage encryption, provide a verified protected pre-migration snapshot and matching key recovery procedure, reject missing keys safely, and rehearse legacy-to-new conversion and restart. Do not downgrade a converted terminal into an incompatible storage format. Browser recovery/restart tests alone do not satisfy this gate.
2. Verify independent R2 uploads, checksums, full isolated restoration, provider lifecycle settings, private access, and preservation of the last good database/config copies. Keep `database/latest/` outside expiring prefixes. The production recovery key must be independently escrowed.
3. Verify actual OTP, password recovery, backup failure and recovery emails. SMTP acceptance and recipient-confirmed arrival are separate evidence. Only the authorized test inbox is used.
4. Pass isolated tenant/session/authentication tests under the DML-only login, role-denial checks, all-terminal pilot, offline billing and one-time reconciliation after reconnection.
5. Build the reviewed release images, identify the exact source revision and image IDs, and review schema compatibility with rollback images. Do not deploy arbitrary later changes from a moving branch.

## Prepared changes

- `docker-compose.yml` starts the API with an explicit Node entrypoint. This supports the existing rollback image as well: its legacy entrypoint must not attempt migrations using a restricted runtime login.
- `docker-compose.migrate.yml` supplies a separate credential only to a short-lived migration service. The API service does not receive that credential.
- `tooling/deployment/split-database-roles.sql` transfers ownership to `jamanvaar_migrator`, gives `jamanvaar_app` DML and sequence access, denies schema creation/TRUNCATE/migration-history writes and migration-role membership, and configures future grants. Runtime retains read-only migration history for startup verification. It does not change restaurant records or the existing runtime password.
- Production email transport requires TLS. Backup helper mail also requires TLS.
- The backup tool reads R2 credentials from `~/.config/jamanvaar/offsite.env`; it continues to use the original recovery key. It keeps verified last-good remote copies, checks existing object contents, and tests full recovery from R2 when the weekly recovery job runs.

The SQL role split passed on a network-isolated PostgreSQL 15 restore of production: all 69 table counts and both checked financial totals were preserved. The current API image booted with the restricted login through both the explicit Node entrypoint and its existing legacy entrypoint with no pending migrations. After another verified off-site backup, the role split was applied to production without restarting its API. Live checks deny schema creation, temporary tables, TRUNCATE, migration-history writes and migration-role membership. The API remains healthy.

## Deployment sequence after all gates pass and approval is received

1. Pin the reviewed source revision. Preserve server-only nginx blocks; the proxy serves other products. Retain user worktree changes. Save the complete rendered service configuration privately, without printing its secrets, plus source revision, image IDs and external credential-file locations.
2. Create a fresh full database and encrypted application-configuration backup into a new deployment recovery directory. Verify a full isolated restore and the off-site read-back. Preserve existing local and remote recovery points and the original encryption key. Preserve the private external R2 and migration credential files independently; the legacy configuration archive covers repository `.env`, nginx and Compose, not these external files.
3. Tag all current application images under a unique deployment ID as immutable rollback references. Do not overwrite the only rollback copy. Build every applicable candidate image before replacing any container. Check free disk and memory; do not prune existing recovery images or volumes to force a build through.
4. The first role cutover is already complete without a container restart. The new reviewed Compose entrypoint makes future API starts independent of schema-changing startup logic. Verify health and the unchanged runtime identity before proceeding.
5. The migration password is already in a mode-600 file at `~/.config/jamanvaar/migration.env`, outside the checkout. Do not change existing runtime, signing, payment or backup encryption secrets. If grants need reapplication, feed the migration password to the bootstrap administrator's `psql` process through its environment, never command-line values. Use the reviewed SQL with short lock timeout; abort the transaction on failure.
6. Load `.env`, the external off-site credential file and the separate migration credential file only for the one-off migration service. Run the supported `prisma migrate deploy` command. Verify migration status and reapply grants if a reviewed migration creates new objects. Keep the API's runtime environment free of the migration credential.
7. Copy and verify historical restaurant/device objects to R2 before enabling direct API storage there. The initial copy is already performed during readiness work, but repeat it immediately before and after cutover to cover intervening backups. Keep the local mirror enabled.
8. Recreate only the reviewed application services with the candidate images. Keep `kiosk_db`, persistent volumes and `kiosk_proxy` intact. If the nginx file needs a change, preserve other sites' blocks and bound-file inode, validate `nginx -t`, then reload only after validation. Do not recreate the shared proxy.
9. Upgrade only disposable pilot profiles/devices first. Record queued transactions, verify protected snapshots, close old windows, upgrade, restart, bill offline and reconnect. Confirm a single sale has one canonical order, the expected payment allocation and expected KOTs. Keep device registrations and IndexedDB/SQLite data together.
10. Run post-deployment smoke checks: HTTPS and all application routes; actual test-account OTP and owner login; session refresh/logout/revocation; two-restaurant/branch isolation; device activation and staff PIN roles; POS/POS Admin/Captain/KDS/Kiosk workflows; sandbox gateway flow; printing; offline/reconnect reconciliation; R2 backup/read-back/restore; notification delivery. A 200 response alone is not a functional pass.
11. Observe errors, synchronization queues, backup status, email failures, CPU, memory and disk. Roll back on authentication, isolation, financial reconciliation, unexpected data loss or persistent sync failures. Expand the pilot only after evidence passes.

The updated deployment script invokes a separate migration job and loads external R2 settings. It is **not an authorization to deploy**. This release uses a pinned base Git commit, reviewed overlay checksum and explicit candidate image IDs; do not deploy a moving branch. Existing production-only nginx changes remain in place.

## Rollback

- Preserve the newly separated privileges and use the reviewed Compose API entrypoint with saved images. An image rollback must not restore legacy automatic migrations or give schema ownership back to the runtime role.
- Image rollback is allowed only after schema compatibility is verified. The role-only ownership change was rehearsed with the current API image; that does not establish compatibility for arbitrary future schema migrations.
- Keep R2 credentials, local mirror and encryption keys in place. Returning API storage to local-only requires confirming all referenced objects still exist locally first. Do not switch to an empty backend or delete off-site copies.
- Terminal format rollback is separate: if the old application cannot read the new format, preserve the migrated profile and use the verified recovery path on a separate disposable device. Do not clear an existing terminal or overwrite an unsynchronized database.
- Restore the whole production database only as an explicit incident action in an agreed write-pause window. First preserve the current state and restore the chosen recovery point into isolation. A database restore discards later writes; image rollback does not require one by default.
- Prior backup script copies are retained in `~/kiosk-backup` with `.before-r2-20261228` suffixes. Do not restore an old recovery implementation that omits the new migration owner role: post-split dumps need both owner roles to exist. Preserve off-site recovery behavior, credentials and every existing recovery object while repairing tooling.

Approval must identify the final candidate revision/images, remaining accepted limitations, pilot scope and maintenance window. No production-readiness claim or deployment approval request is appropriate while a critical gate remains FAIL or BLOCKED.

## Candidate prepared in this session

The reviewed candidate is `/home/ubuntu/kiosk-readiness-20261228T113907Z`, based on Git commit `ee8c1ca7101232041f7c828d697179dc889033f9` plus source overlay SHA-256 `3edfdc6c4673e1071ab6f2caaa3c09cda578e415c5df2c26bf1d1d9cdef003a8`. Reviewed source file modes are normalized before image builds; runtime secrets remain outside that tree.

The final [image manifest](../reports/production-readiness-2026-12-28/candidate-images.json) must carry that exact overlay digest. Use its immutable image IDs, not a new branch checkout or an unverified rebuild. [Configuration review](../reports/production-readiness-2026-12-28/config-review.json) verifies preservation of critical existing secrets and exclusion of the migration credential from the API. [API rehearsal](../reports/production-readiness-2026-12-28/candidate-rehearsal.json) verifies one-off migration and both API entrypoints against an isolated PostgreSQL 15 restore.

Existing application images and container IDs are recorded in [rollback-images.json](../reports/production-readiness-2026-12-28/rollback-images.json). The VM also has a rollback Compose override under the candidate's `build-results/`. Before replacement, preserve private full configuration and tag these existing images; do not prune either image set. Use Compose project `kiosk`, the verified candidate image override and `--no-deps` for the approved application services. Never run Compose down, remove volumes, reset devices or recreate the shared proxy during this release.

Browser test devices are the authorized pilot scope. Physical printers/native packages and an external-provider payment sandbox remain unverified; the payment integration suite uses a mock gateway and no live charges. Terminal image rollback to the previous plaintext-only bundle is unsafe for profiles already converted. Preserve their data and keys and use a compatible forward fix or isolated recovery instead.
