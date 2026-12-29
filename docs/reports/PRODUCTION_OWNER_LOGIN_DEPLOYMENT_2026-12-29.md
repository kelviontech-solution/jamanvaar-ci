# Owner login and latest-code integration — 29 December 2026

The integrated owner-login release is deployed and verified at application revision 52d1eaf13f553ad490df9148289dde1958d09d00 (29 December 2026, 05:45 UTC). All eight images match the reviewed source. Source is pushed to GitHub main and ready for the team to build EXE/APK packages; no native installer was built in this task.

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
| Integrated browser acceptance and data recovery | PASS | Fresh first entry through all five modules, existing-profile protected exports/restarts, offline cash/reconnection, encrypted-file fail-closed checks and generated production CSP checks passed before the final native-session follow-up. |
| Final Git push, production-origin image build and second deployment | PASS | [Pinned images](owner-login-deployment-2026-12-29/integrated-production/images.json), [deployment and preservation](owner-login-deployment-2026-12-29/integrated-production/deployed.json). Eight services running; database/proxy unchanged; credentials, registrations, keys, orders and payments preserved. |
| Completion email | PASS | [SMTP acceptance receipt](owner-login-deployment-2026-12-29/completion-email.json). One message submitted to kelviontech@gmail.com at 05:49 UTC, with the source revision and EXE/APK packaging handoff. Human inbox receipt is not independently confirmed. |
| Physical/native devices and real payment-provider charging | BLOCKED | Not exercised in this browser-based login release. Existing limitations remain; no hardware or live-charge certification is claimed. |

## Native source handoff and final verification scope

Application source `52d1eaf13f553ad490df9148289dde1958d09d00` is pushed to GitHub main and pulled on the local machine and VM. [Native build handoff](../development/OWNER_LOGIN_NATIVE_BUILD_HANDOFF_2026-12-29.md).

| Check | Status | Evidence |
|---|---|---|
| Final focused API/security checks | PASS | [105/105](owner-login-deployment-2026-12-29/final-focused-api.json). Includes owner first-login, shared Admin entitlement/session enforcement, and existing registered Branch Core service behavior. |
| Installed-origin Admin session | PASS | [6/6](owner-login-deployment-2026-12-29/native-origin.json): encrypted refresh persistence, restoration without cookies, password/key prompts absent, server logout and cached-access rejection. Chromium simulated the native origin. |
| Five native configurations | PASS | [Code review](owner-login-deployment-2026-12-29/native-code-review.json). WebAssembly workers permitted without arbitrary JavaScript evaluation. Admin TypeScript check passed. |
| Final EXE/APK build and physical device acceptance | BLOCKED | Deliberately not performed: the owner requested code verification only; the team's packager will build and test installers. No binary or hardware certification is claimed. |
| Full final regression repeat | BLOCKED | Deferred at the owner's explicit request to prioritize the basic login flow and packaging handoff. Earlier broad attempts failed on fixtures assuming key-only Admin enrollment or old quota/console behavior; those attempts are not reported as passing. Selected fixtures were updated to authenticated enrollment and rerun. The prior baseline's 2,957 root / 251 focused API results remain historical evidence, not a full final-suite pass. |

The final follow-up adds encrypted installed-Admin refresh transport, keeps standard Bearer-prefixed owner headers compatible, separates Admin refresh throttling from public password login, and includes personal Admin browsers in entitlement-disruption warnings while excluding them from physical terminal quotas.

## Merge decisions and security

The latest branch included Admin UI improvements, privacy controls, protected staff/kiosk proof vaults, session-role invalidation, sign-in notifications, fonts and video policy fixes. These were retained. The deployed transaction-encryption format, its key identifiers, verified migration snapshots, format markers and fail-closed behavior remain authoritative in the browser worker. The alternate cipher's explicit engine interface remains compatible for its existing tests; either format is refused rather than implicitly overwriting the other. Two actual SQLite tests prove preservation in both directions. Existing IndexedDB keys are never deleted or replaced to resolve the merge.

The new Admin login path also sends the team's sign-in notification. Reserved `.invalid` fixture recipients are suppressed in production without changing normal customer notifications; isolated SMTP tests still exercise actual transport. Background refresh cannot extend the seven-day idle deadline. Admin and terminal refresh cookies remain separate, and Admin APIs/event streams require the corresponding revocable user session.

The production dependency audit reports zero high or critical findings and five remaining moderate archive/glob transitive findings. They are recorded in [the audit evidence](owner-login-deployment-2026-12-29/production-dependency-audit.json), not declared fixed. Zod and cross-spawn were upgraded for their current advisories; collection schemas, sparse language maps, validation errors and inferred DTO types were adapted and tested. Vite, WebSocket and HTML-parser patches address development-tool advisories. Remaining legacy S3 test-server advisories are confined to development dependencies and loopback-only test fixtures; these packages are omitted from the production API image.

Initial failing verification attempts are retained. Missing generated menu-photo copies were fixed by running the repository's asset preparation; the CSP test now validates the same generated hash policy used by the image. Test fixture hooks have a separate setup timeout, and the RBAC test restores the temporary owner-status changes it makes in the disposable database. A Vite process was restarted after dependency replacement. These are not production account resets or relaxed authorization checks.

## Recovery and operating references

The VM's `~/kiosk-backup/production-release-current.json` is the authority for the effective source, pinned Compose images and environment-file locations. Existing data, passwords, physical terminal registrations, encryption keys and backups must remain intact. Database migrations use the separate migrator; the API retains its DML-only runtime credential. Production backups and isolated PostgreSQL 15 reconciliation passed before the first cutover; a fresh off-site checkpoint and PostgreSQL 15 rehearsal also passed before the integrated cutover.

Do not blindly downgrade to an API that ignores session-bound personal Admin credentials. Retain compatible enforcement or revoke only the affected management-browser credentials and refresh sessions as part of an explicitly reviewed rollback. Do not reset the database or physical devices, replace encryption keys, clear browser profiles, or restore over live transactions as routine code rollback. The additive schema and chosen owner passwords stay in place.


## Final live acceptance

| Check | Status | Evidence |
|---|---|---|
| Fresh off-site checkpoint and isolated restore | PASS | Encrypted daily checkpoint at 05:32 UTC; R2 download/checksum and all 69 tables reconciled at 05:33 UTC. Existing key retained. |
| Final production-image PostgreSQL 15 rehearsal | PASS | [Preservation/runtime entrypoint](owner-login-deployment-2026-12-29/integrated-production/pg15-rehearsal.json), [21 login/session checks](owner-login-deployment-2026-12-29/integrated-production/image-pilot.json). |
| Final public HTTPS/browser smoke | PASS | [40/40](owner-login-deployment-2026-12-29/integrated-production/post-deployment-smoke.json). |
| Final authenticated live login | PASS | [13/13](owner-login-deployment-2026-12-29/integrated-production/authenticated-browser.json). All five modules; shared password; secure Admin cookie; fresh personal browser; rejection of temporary password and bare Admin credential. |
| Synthetic fixture cleanup | PASS | Only the uniquely named release restaurant and plan were removed. No existing tenant or device reset. |

The initial smoke assertion failed because Captain returned two identical nosniff values from application and proxy. The HTTP response was 200 and both values were verified. The assertion now requires every comma-separated value to equal nosniff; the original attempt is retained in initial-smoke-header-check.json. No security header was removed or relaxed.
