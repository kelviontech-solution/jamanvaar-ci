# Owner login: EXE and APK source handoff

Build-ready application source: `52d1eaf13f553ad490df9148289dde1958d09d00` on GitHub `main`. Later report-only commits may follow. Pull before building and retain the existing application identifiers, signing material, updater keys and user data directories.

Use `VITE_CLOUD_API_BASE_URL=https://system.kelviontech.in` for terminal/Admin production builds. Use the repository's existing platform packaging procedure and check each application's build environment; do not package a localhost QA endpoint or a previously generated `dist` directory. Rebuild the frontend from this source through the normal Tauri build. Select the next release version using the existing release process.

The shared first-login password screen applies to POS, Restaurant Admin, KDS, Captain and Kiosk. Newly issued owners use registered email or Jaman ID and their issued phone-number password, verify the module's activation key, and choose a password once across the restaurant account. Existing passwords and registrations are preserved. Other terminal activation/PIN rules remain in effect.

Restaurant Admin activation is account-wide. A later personal device signs in with the changed password without another activation key. Its session expires after seven days without use. Installed Admin shells use an encrypted refresh vault and explicit native refresh transport; browser Admin uses its separate HttpOnly cookie. Logout revokes the corresponding server session. SQLite worker policies permit WebAssembly without enabling arbitrary JavaScript evaluation.

Verification: code/configuration review for all five native applications, Admin TypeScript check, 105 focused API/security checks, and six Chromium checks at the installed application's `tauri.localhost` origin passed. See the linked production report for deployment evidence. No EXE/APK was built or signed in this task, as requested. These checks do not certify an actual Android WebView, Windows installer, hardware peripheral or payment provider.

After packaging, test fresh activation/password setup, sign-in on another module with the changed password, Admin restart/session restoration, logout, and an existing installed profile upgrade before distributing installers. Preserve local billing data, encryption keys and device registrations during updates.
