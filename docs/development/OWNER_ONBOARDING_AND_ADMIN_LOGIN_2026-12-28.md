# Owner onboarding and Restaurant Admin login

Confirmed requirements:

- Owners can use their registered email or Jaman ID in the same username field.
- Newly issued kits use the registered phone number as a temporary password. Existing restaurants retain their passwords and device registrations.
- The first successful module activation requires the owner to choose a strong new password. This is one account-wide operation, not one operation per module. The temporary password must not authorize normal application access.
- Restaurant Admin activation is once per restaurant, not once per browser. New personal phones/laptops subsequently use the owner's changed password without another key.
- Newly issued Restaurant Admin keys do not expire; revocation, restaurant suspension and subscription/product checks continue to apply.
- Restaurant Admin sessions expire after seven days without use. Ordinary terminal/PIN/session rules remain unchanged.

Implementation boundaries:

1. Add explicit, additive server state for first-password setup, account-level admin activation, and browser-admin sessions. Existing rows default to their existing behavior; do not infer initial passwords from live phone numbers or replace existing hashes.
2. Verify both owner credentials and the matching activation key before issuing a short-lived, single-use password-setup challenge. No access, refresh or device credential is issued while setup is incomplete. Completion must be atomic under parallel requests.
3. Share the first-password screen and client handshake across POS, KDS, Captain, Kiosk and Restaurant Admin. Preserve the current staff PIN and offline transaction flows.
4. Personal Admin browsers still receive a distinct identity for existing synchronization/branch/signature plumbing. That identity requires a current, revocable owner/manager session and must not act as an indefinitely authorized terminal credential. Personal browsers do not consume additional terminal license seats.
5. Persist Admin activation on the restaurant and preserve explicit key revocation. Keep entitlement, restaurant, branch, role and cross-tenant checks. Do not use one shared device bearer credential on all browsers.
6. Implement seven-day inactivity on the server and matching browser session behavior; background polling must not silently replace the chosen inactivity rule. Keep refresh credentials in HttpOnly cookies and preserve rotation/replay protection.
7. Update the onboarding wizard, printed/downloaded issue kit, welcome instructions, identifier labels and recovery navigation consistently.

Verification must cover first entry through each module, one shared password change, old phone password rejection, mismatched/revoked/expired terminal keys, setup replay/concurrency, email/Jaman ID equivalence, duplicate email handling, new-browser Admin sign-in without a key, seven-day inactivity, background refresh, logout/revocation, tenant/branch/product isolation, offline/reconnect billing, and existing-account/device regression cases.

Production remains on the approved deployed release during implementation. Use disposable local databases and browser profiles, not production restaurants or existing terminal profiles. Deployment requires a separately verified candidate, recovery checkpoint and owner approval.

Implemented security details:

- Setup challenges expire after 15 minutes, use a separate JWT issuer/audience and a stored hashed nonce, and complete atomically. Completion returns a replacement activation proof bound to the verified key and current password hash. Proofs issued under the temporary password cannot create an owner session afterward.
- Admin uses a separate HttpOnly refresh cookie, preserving other modules' sessions in the same browser. Server-side session records enforce idle expiry and immediate logout/revocation. Background rotation preserves the existing deadline; recent user activity can renew it.
- Admin device APIs and live event streams require the matching owner session as well as their browser identity. The public key-only activation endpoint cannot create Admin access. Accountants retain read-only permissions.
- The migration tags existing POS_ADMIN registrations as requiring a management session and backfills the restaurant grant. Existing owners may need one password sign-in to establish the new session, but retain their password, registration and activation grant.

Deployment and rollback requirements:

1. Freeze a reviewed login-only release manifest; this workspace also contains changes from the earlier security release and unrelated work. Rebuild production images using production API origins and matching CSP hashes.
2. Rehearse the migration on the production PostgreSQL major version using an isolated protected copy. The completed local legacy rehearsal used PostgreSQL 18, not the production PostgreSQL 15 engine.
3. Confirm a fresh verified encrypted off-site backup and separately held existing encryption key. Record the currently effective Compose/image configuration, migration state and device-registration counts without copying secrets into reports.
4. Obtain explicit approval for this login release. Coordinate the API/guard and web bundles with the additive migration using the dedicated migrator; runtime remains DML-only. Do not reset databases, devices, passwords or keys. Monitor authentication failures and application health.
5. Smoke-test existing-owner login, a disposable new kit, all five modules, a new personal Admin browser, logout/revocation, branch isolation, synchronization and offline replay. Use synthetic orders only.
6. Prefer a compatible forward fix. An old API does not understand session-bound personal Admin credentials: blindly reverting it could turn those credentials into permanent device access. Before any legacy API rollback, revoke only session-bound management-browser credentials and their refresh sessions, or retain the new enforcement layer. Preserve physical terminal registrations, restaurant grants, chosen passwords, encrypted backups and encryption keys. Keep the additive schema; do not reverse it by dropping data.
7. If data recovery is necessary, restore and reconcile in isolation first. A database restore over live transactions requires its own explicit recovery decision and is not routine code rollback.
