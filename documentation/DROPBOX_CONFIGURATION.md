# CardNest Backup & Restore

Open **Settings → Backup & data → Backup & Restore** in the browser or on Android. CardNest uses one zoneless Angular panel from the published Backup UI Suite. Install it with `npm install --save-exact @ng-ar/backup-ui@22.3.4` when updating the dependency. Use `npm ci` to install the committed dependency tree. Use Manual Backup to save or restore an encrypted file. Use Dropbox Sync for backup history and scheduling when Dropbox is configured. The combined panel keeps the two backup credentials separate.

| Layer          | Published dependency                                                                                            |
| -------------- | --------------------------------------------------------------------------------------------------------------- |
| Direct npm     | `@ng-ar/backup-ui@22.3.4`                                                                                       |
| Transitive npm | `@ng-ar/backup-core`, `@ng-ar/manual-backup` and `@ng-ar/dropbox-sync`, all at `22.3.4`                         |
| Android        | `io.github.actionanand.ar:dropbox-sync:1.6.2` from Maven Central, with `sync-core` and `sync-crypto` at `1.6.2` |

## Backup files and passwords

Manual Backup and Dropbox use the `.bkcn` extension. Both create compressed, password-encrypted backups and require authenticated encryption for restore. Manual Backup checks the filename allowlist before decoding. Supported ARDS formats and their original passwords remain valid for CardNest payloads. Historical CardNest `.cnbak` files are unsupported. The upgrade leaves existing files and Dropbox objects on their current storage.

Manual and Dropbox credentials have independent scopes. New passwords use the configured 16–128 character policy and weak-password screening. Android can offer the library's biometric reset when an authorized CardNest session has enabled biometric unlocking and a supported biometric is enrolled. The native prompt grants one expiring authorization for the specific engine and operation. Dropbox password recovery can require destructive confirmation and review of eligible remote backups.

## CardNest host responsibilities

CardNest authorizes access with its application PIN and lock state, supplies SQLite backup and restore adapters, validates its own ledger schema and refreshes data after a committed replacement. The suite owns backup credentials and dialogs, compression and encryption, file naming, manual document delivery, Dropbox OAuth, transfers, history, scheduling, retention and restore consent.

CardNest validates the portable SQLite tables, columns, review revision and foreign keys, then replaces the ledger in one transaction. Both hosts count active regular consumer wallets against the configured maximum of 15. Archived wallets and wallets with a nonempty FASTag source ID are excluded. Both adapters reject malformed wallet classification and cyclic wallet-event references.

Receipts are normally stored as inline JPEG data URLs. Both hosts check the bytes and require attachment IDs to belong to their original card transaction. Wallet receipt references must contain inline bytes. Manual Backup can embed a readable legacy receipt reference through the WebView. Headless Dropbox requires bytes already available in SQLite. Missing, unreadable or malformed receipts stop snapshot or restore. Large Android receipt columns are read separately from ordinary SQLite cursor rows.

The receiving device keeps its PIN verifier, biometric and lock preferences, device key, SMS review evidence, drafts, filters, native queue and discovery progress. The archive carries approved financial entries and receipt bytes. Restore ignores older archive entries for SMS and bank discovery. It retains a local SMS decision and its ledger link when the restored target has the same verified financial identity. A missing or changed target goes back to explicit review when evidence is available. Open the item in Android SMS Review and confirm a new transaction or match the correct existing one. Approval updates the retained reconciliation and any ledger or wallet changes together. A repeated approval cannot post a second entry.

Portable files exclude full card numbers and CVVs, including old ciphertext. Card IDs, masked digits and issuer names are insufficient to identify the same underlying card. The suite's existing restore review warns that any saved full card numbers and CVVs on the receiving device will be cleared on confirmation. The SQLite transaction leaves those details intact if restore is cancelled or fails.

Android Manual Backup uses the published file bridge with separate 256 MiB limits for stored and decoded bytes. CardNest builds the snapshot Blob from paged SQLite rows and fingerprints it in fixed-size slices. Inline receipts stay in their original representation. Preview and apply each receive a decoded Blob and independently parse its full JSON. WebView memory remains a restore capacity constraint. Android Dropbox uses the published Maven file adapter and reads rows incrementally without a WebView. Browser backup has separate 64 MiB stored and decoded limits. The suite and the host release their temporary files after cancellation, failure or completion.

On Android, CardNest captures a single-use native authorization request before queueing PIN verification. It checks the same activity, request and credential state before granting access. Revocation retires pending requests and grants; a stale request cannot retire a newer grant. Manual Backup commits the existing SQLite transaction under the captured native generation. Native Dropbox writes a local dataset marker with its commit. Running WebView writers check that marker inside SQLite transactions, and successful native restores request reload through the activity regardless of backup-page state. Both adapters offer replacement.

## Dropbox registration

The public GitHub Pages app provides both Manual Backup and Dropbox Sync using its existing hosted registration. The default production/Android configuration remains disabled pending authorized Android live testing. Public Pages and normal production backup access never request synthetic-data confirmation. When no application PIN is configured, the backup panel opens automatically once local storage is ready; when a PIN is configured, the existing PIN verification remains mandatory.

The explicitly selected `production,dropbox-test` browser build and `backup-validation` Android build retain the synthetic-data safeguard. A successful confirmation is remembered only in the running app session, for the same dataset generation, PIN credential revision and lock revision. Reopening the route does not require confirmation again in that session. Reloading the app, replacing data, or changing security state requires a new confirmation. Consent does not preserve the separate host-access grant or bypass PIN checks. The public Pages workflow selects `production,github-pages` instead.

Configure a Dropbox **App Folder** app with CardNest as the assigned folder name and grant account-info read, file metadata read, and file content read/write. These are dedicated managed directories relative to the authorized App Folder.

| Environment                                           | Local credential namespace        | Remote managed directory               |
| ----------------------------------------------------- | --------------------------------- | -------------------------------------- |
| Android production (disabled pending live validation) | `cardnest`                        | `/cardnest-managed-test-backups`       |
| Public web                                            | `cardnest-test`                   | `/cardnest-managed-test-backups`       |
| Local and hosted browser validation                   | `cardnest-validation`             | `/cardnest-managed-validation-backups` |
| Isolated Android validation                           | `cardnest-test` (separate app ID) | `/cardnest-managed-validation-backups` |

The browser uses the exact registered redirect URI. Public Pages retains `https://actionanand.github.io/card-nest/dropbox/callback`, the same app key, namespace and managed directory as the earlier hosted integration. The `-test` suffix is retained for compatibility with existing hosted credentials and backups; no remote data or local credentials are migrated or deleted. Use a separate registration or isolated account/data for validation. Local validation can use `http://localhost:3028/dropbox/callback`. Android uses the library manifest's `db-<app-key>` scheme generated at Capacitor sync. Use `npm run configure:dropbox` with the registered App Key in the existing CI environment variable. Never commit credentials or use the production registration in automated tests.

The public browser uses the library's OAuth PKCE transaction across the full redirect. A full web document unload must not explicitly clear that pending transaction; the callback must authorize the host again before the library completes the exchange. In-app navigation, host locking, and back/forward-cache restoration still retire access. A Chromium test against the production Pages build and synthetic OAuth/provider responses verified the redirect, token exchange, account discovery, and exact managed-directory listing, both without a PIN and with a PIN required at initial entry and on return. No real Dropbox account or files were accessed.

Maven 1.6.2 resumes observing recovered Android waiting notifications after temporary WorkManager or storage failures. It backs off within the original schedule window and stops observing when the notice is dismissed. WorkManager owns backup execution and retries. CardNest uses the existing library notification permission and supplies its host authorization policy. [Native release notes](https://github.com/actionanand/ar-dropbox-sync/releases/tag/1.6.2)

The browser must keep an eligible page open for scheduling. Android registers the host dataset in `Application.onCreate` and uses the library's WorkManager scheduling, network checks and foreground notifications. CardNest retires the active backup grant when security changes or the app locks. The host permits unattended backup when it has verified that no application PIN is stored. A PIN-protected installation can run a scheduled backup only while the native backup grant is current. Failure to read the credential state prevents unattended work. Background restore is disabled. Restore and password reset require a reviewed, authorized foreground session. Default scheduling is manual, with a 03:00 local time and connected network policy. Web creates additional encrypted backups without automatic deletion or a retention limit. When Android Dropbox is enabled and connected to the same Dropbox app and account, it recognizes the matching `CardNest-*.bkcn` files in the shared folder; the native engine targets the latest two matching backups after a successful verified backup. It retains additional files when timestamps tie at the cutoff or when a recovery point cannot be safely authenticated or deleted. Connecting or listing alone must not delete data. No previously separate remote folder is moved or deleted. Restore remains explicit and reviewed, not an automatic ledger merge.

## Android compatibility and review

CardNest 1.3.0 requires Android 8.0 or API 26. Android 7.0 and 7.1 devices can keep their installed release. The new release is unavailable to those devices. Use an [Angular-supported WebView](https://angular.dev/reference/versions#browser-support). CardNest retains the production package ID, target and compile SDK 36, signing and versionCode automation.

The isolated validation package `com.actionanand.cardnest.app.backupvalidation` has private app data and runs with Dropbox disabled and without SMS permissions. Use JDK 21, Android SDK 36, and the repository Node and npm versions in a Linux-filesystem checkout.

```sh
nvm use
test "$(node -p 'process.platform')" = linux
npm ci
npm run build:android:backup-validation
npx cap add android
CARDNEST_BACKUP_VALIDATION=1 npx cap sync android
node scripts/verify-backup-validation.mjs
(cd android && ./gradlew --max-workers=2 testDebugUnitTest :app:assembleDebug :app:assembleDebugAndroidTest :app:assembleRelease)
(cd android && ./gradlew -I ../scripts/verify-backup-maven.gradle verifyBackupMaven)
```

For executed results, native device commands and release gates, see the [CardNest validation report](BACKUP_VALIDATION.md).
