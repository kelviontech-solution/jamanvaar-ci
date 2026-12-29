# Owner login and latest-code integration — 29 December 2026

The initial owner-login release is live and verified. The final integration with the team's latest Git changes is being prepared; final deployment and completion notification are not yet marked complete.

The owner authorized deployment, commit/push, pulling teammates' changes on both machines, and one completion email to kelviontech@gmail.com. Emergency mail is authorized only if progress truly requires the owner's input; none has been necessary.

| Check | Status | Evidence |
|---|---|---|
| Initial production migration and seven application replacements | PASS | [Initial deployment](owner-login-deployment-2026-12-29/deployed.json). Existing credentials, registrations, activation keys and financial aggregates matched across cutover. Database, shared proxy and QR guest were unchanged at this first stage. |
| Initial live HTTPS/browser checks | PASS | [40 checks](owner-login-deployment-2026-12-29/post-deployment-smoke.json). |
| Initial authenticated production browser acceptance | PASS | 13 checks: email/temporary password, verified-key password setup, shared password across all five modules, retained Admin session, new personal browser using Jaman ID, secure cookie and rejection of key-only Admin access. Only a synthetic release tenant was used and then removed. |
| Team changes fetched locally and pulled on VM | PASS | Remote baseline `7d20ad109c092ae4cf09ac37c4f4f01756be208d`. Integration performed in a separate local worktree and VM checkout; original operational configuration and unrelated local edits preserved. |
| Integrated full root regressions | PASS | [2,957/2,957](owner-login-deployment-2026-12-29/integrated-root.json). |
| Integrated API/security regressions | PASS | [251/251](owner-login-deployment-2026-12-29/integrated-api.json), including new privacy, recent-login, role/session and isolated actual SMTP/S3 transport tests. |
| Six frontend typechecks/builds | PASS | [Build evidence](owner-onboarding-2026-12-28/build-checks.json). |
| Integrated browser acceptance and data recovery | IN PROGRESS | Fresh first entry through all five modules passed. Existing-profile protected exports/restarts and offline cash/reconnection checks passed. Final encrypted-file/CSP repeat pending at report creation. |
| Final Git push, production-origin image build and second deployment | IN PROGRESS | Final candidate is not yet recorded. |
| Completion email | BLOCKED | Intentionally withheld until final deployment verification finishes. No completion email has been sent. |
| Physical/native devices and real payment-provider charging | BLOCKED | Not exercised in this browser-based login release. Existing limitations remain; no hardware or live-charge certification is claimed. |

## Merge decisions and security

The latest branch included Admin UI improvements, privacy controls, protected staff/kiosk proof vaults, session-role invalidation, sign-in notifications, fonts and video policy fixes. These were retained. The deployed transaction-encryption format, its key identifiers, verified migration snapshots, format markers and fail-closed behavior remain authoritative in the browser worker. The alternate cipher's explicit engine interface remains compatible for its existing tests; either format is refused rather than implicitly overwriting the other. Two actual SQLite tests prove preservation in both directions. Existing IndexedDB keys are never deleted or replaced to resolve the merge.

The new Admin login path also sends the team's sign-in notification. Reserved `.invalid` fixture recipients are suppressed in production without changing normal customer notifications; isolated SMTP tests still exercise actual transport. Background refresh cannot extend the seven-day idle deadline. Admin and terminal refresh cookies remain separate, and Admin APIs/event streams require the corresponding revocable user session.

The production dependency audit reports zero high or critical findings and five remaining moderate archive/glob transitive findings. They are recorded in [the audit evidence](owner-login-deployment-2026-12-29/production-dependency-audit.json), not declared fixed. Zod and cross-spawn were upgraded for their current advisories; collection schemas, sparse language maps, validation errors and inferred DTO types were adapted and tested. Vite, WebSocket and HTML-parser patches address development-tool advisories. Remaining legacy S3 test-server advisories are confined to development dependencies and loopback-only test fixtures; these packages are omitted from the production API image.

Initial failing verification attempts are retained. Missing generated menu-photo copies were fixed by running the repository's asset preparation; the CSP test now validates the same generated hash policy used by the image. Test fixture hooks have a separate setup timeout, and the RBAC test restores the temporary owner-status changes it makes in the disposable database. A Vite process was restarted after dependency replacement. These are not production account resets or relaxed authorization checks.

## Recovery and operating references

The VM's `~/kiosk-backup/production-release-current.json` is the authority for the effective source, pinned Compose images and environment-file locations. Existing data, passwords, physical terminal registrations, encryption keys and backups must remain intact. Database migrations use the separate migrator; the API retains its DML-only runtime credential. Production backups and isolated PostgreSQL 15 reconciliation passed before the first cutover; another fresh checkpoint is required before the integrated cutover.

Do not blindly downgrade to an API that ignores session-bound personal Admin credentials. Retain compatible enforcement or revoke only the affected management-browser credentials and refresh sessions as part of an explicitly reviewed rollback. Do not reset the database or physical devices, replace encryption keys, clear browser profiles, or restore over live transactions as routine code rollback. The additive schema and chosen owner passwords stay in place.
