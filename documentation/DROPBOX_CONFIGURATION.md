# CardNest Backup & Restore

Open **Settings → Backup & data → Backup & Restore** in the browser or on Android. CardNest uses one zoneless Angular panel from the published Backup UI Suite. Install it with `npm install --save-exact @ng-ar/backup-ui@22.3.2` when updating the dependency. Use `npm ci` to install the committed dependency tree.

| Layer          | Published dependency                                                                                            |
| -------------- | --------------------------------------------------------------------------------------------------------------- |
| Direct npm     | `@ng-ar/backup-ui@22.3.2`                                                                                       |
| Transitive npm | `@ng-ar/backup-core`, `@ng-ar/manual-backup` and `@ng-ar/dropbox-sync`, all at `22.3.2`                         |
| Android        | `io.github.actionanand.ar:dropbox-sync:1.6.1` from Maven Central, with `sync-core` and `sync-crypto` at `1.6.1` |

## Backup files and passwords

Manual Backup and Dropbox use the `.bkcn` extension. Both create compressed, password-encrypted backups and require authenticated encryption for restore. Manual Backup checks the filename allowlist before decoding. Supported ARDS formats and their original passwords remain valid for CardNest payloads. Historical CardNest `.cnbak` files are unsupported. The upgrade leaves existing files and Dropbox objects on their current storage.

Manual and Dropbox credentials have independent scopes. New passwords use the configured 16–128 character policy and weak-password screening. Android can offer the library's biometric reset when an authorized CardNest session has enabled biometric unlocking and a supported biometric is enrolled. The native prompt grants one expiring authorization for the specific engine and operation. Dropbox password recovery can require destructive confirmation and review of eligible remote backups.

## CardNest host responsibilities

CardNest authorizes access with its application PIN and lock state, supplies SQLite backup and restore adapters, validates its own ledger schema and refreshes data after a committed replacement. The suite owns backup credentials and dialogs, compression and encryption, file naming, manual document delivery, Dropbox OAuth, transfers, history, scheduling, retention and restore consent.

The host stores canonical data and inline JPEG receipts in its SQLite tables. Replace runs with SQLite constraints, cancellation, a revision fence and authorization checks before commit. The receiving device keeps its PIN verifier, biometric and lock preferences, and device-bound key. Backups exclude the sensitive card-secret store, full card credentials and unreviewed SMS content. Merge is unavailable. A snapshot with missing receipt bytes cannot serve as a valid restore.

Android Manual Backup uses `nativeFiles: {}`. The published bridge stages and streams fixed-size chunks with separate 256 MiB limits for stored and decoded bytes. Its Angular `BackupDataAdapter` still supplies and receives a Blob. CardNest's WebView adapter materializes SQLite JSON and parses that JSON during restore, so WebView memory remains a capacity constraint. Native Dropbox uses the Maven `FileBackupDataAdapter` directly with its own SQLite connection and separate 256 MiB limits. It reads ledger rows incrementally. The browser applies separate 64 MiB limits to the stored and decoded data.

## Dropbox registration

Production Dropbox remains disabled pending authorized live testing. Configure a Dropbox **App Folder** app with CardNest as the assigned folder name and grant account-info read, file metadata read, and file content read/write. These are dedicated managed directories relative to the authorized App Folder.

| Environment                          | Namespace       | Managed directory                |
| ------------------------------------ | --------------- | -------------------------------- |
| Production                           | `cardnest`      | `/cardnest-managed-backups`      |
| Hosted pilot and isolated validation | `cardnest-test` | `/cardnest-managed-test-backups` |

The browser uses the exact registered redirect URI. Hosted validation uses `https://actionanand.github.io/card-nest/dropbox/callback`. Local validation can use `http://localhost:3028/dropbox/callback`. Android uses the library manifest's `db-<app-key>` scheme generated at Capacitor sync. Use `npm run configure:dropbox` with the registered App Key in the existing CI environment variable. Never commit credentials or use the production registration in automated tests.

The browser must keep an eligible page open for scheduling. Android registers the host dataset in `Application.onCreate` and uses the library's WorkManager scheduling, network checks and foreground notifications. CardNest interrupts work on loss of host authorization. Unattended backups are available when CardNest has no application PIN. PIN-protected installations require an authorized session. Restore requires an active reviewed native session. Default scheduling is manual, with a 03:00 local time and connected network policy. The application retains two matching backups in the configured managed directory.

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
