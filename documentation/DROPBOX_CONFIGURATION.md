# CardNest Backup & Restore

Open **Settings → Backup & data → Backup & Restore** on web or in the
isolated Android candidate. The suite owns backup passwords, file delivery,
restore review and Dropbox UI. CardNest supplies startup authorization, a
SQLite snapshot and a guarded SQLite replacement. Angular stays zoneless.

| Layer                       | Published dependency                                                         |
| --------------------------- | ---------------------------------------------------------------------------- |
| Direct npm dependency       | @ng-ar/backup-ui 22.3.1                                                      |
| Transitive npm dependencies | @ng-ar/backup-core, @ng-ar/manual-backup and @ng-ar/dropbox-sync, all 22.3.1 |
| Native bridge dependency    | io.github.actionanand.ar:dropbox-sync:1.6.0 from Maven Central               |

The Android candidate uses its own application ID
(`com.actionanand.cardnest.app.backupvalidation`) and app-private SQLite
database. It requires API 26. Android 7.0 and 7.1 devices cannot install it.
The regular API 24 build keeps the prior local backup flow until the minimum
SDK and production rollout receive separate approval.

## Default settings

| Setting                              | Default                                                     |
| ------------------------------------ | ----------------------------------------------------------- |
| App and filename prefix              | CardNest                                                    |
| Production and validation namespaces | cardnest and cardnest-test                                  |
| Dropbox production directory         | /cardnest-managed-backups                                   |
| Dropbox validation directory         | /cardnest-managed-test-backups                              |
| New and historical extensions        | bkcn and cnbak                                              |
| Password protection                  | Enabled for manual and Dropbox                              |
| New password policy                  | 16–128 characters with weak-password rejection              |
| Compression                          | On                                                          |
| Initial schedule                     | Manual, 03:00, Sunday, connected                            |
| Native retention target              | 2 in the managed directory, pending the native Dropbox host |
| Browser and legacy transport         | 64 MiB stored and 64 MiB decoded                            |
| Android manual file transport        | 256 MiB stored and decoded by default, up to 1 GiB each     |

Configuration lives in `src/environments`. Android manual file transport
bounds bridge transfers. CardNest still materializes SQLite rows, JSON and
Blobs in the WebView. Actual dataset capacity depends on device memory.

New suite snapshots omit the PIN verifier, device-specific unlock
preferences, the sensitive card-secret store and its key, and pending SMS
message payloads. SQLite retains the receiving device's PIN verifier and
security preferences when restoring. CardNest restores ledgers, preferences
and embedded receipt bytes in replace mode. Historical encrypted CardNest
files use an import-only decoder and their original password.

## Dropbox registration

Production Dropbox stays disabled. Use a separate Dropbox **App Folder**
application and an isolated browser profile with synthetic records. The
registration needs account info read, file metadata read, and file content
read/write. Register the exact callback URL for the validation target.

- Hosted validation uses `https://actionanand.github.io/card-nest/dropbox/callback`.
- Local validation uses `http://localhost:3028/dropbox/callback`.

GitHub Actions continues to pass the public Dropbox App key in
`DROPBOX_APP_KEY`. Run `npm run configure:dropbox` to substitute the
placeholder in the eligible environment files. The browser integration runs
while an eligible page is available. Native Dropbox registration,
background synchronization and transactional restore need the app-native
dataset adapter. The isolated Android build leaves Dropbox disabled.

## WSL2 Android validation build

Use a Linux-filesystem checkout, the repository's Node/npm versions,
JDK 21 and Android SDK 36.

```sh
nvm use
test "$(node -p 'process.platform')" = linux
npm ci
npm run build:android:backup-validation
npx cap add android   # once in a new checkout
CARDNEST_BACKUP_VALIDATION=1 npx cap sync android
node scripts/verify-backup-validation.mjs
(cd android && ./gradlew --max-workers=2 testDebugUnitTest assembleDebug assembleRelease)
sha256sum android/app/build/outputs/apk/debug/app-debug.apk
```

The isolated app asks for synthetic-data consent. It uses the Android
document picker with the published native manual transport. Manual
biometric reset uses CardNest's existing unlock preference and the Maven
system prompt. The native grant expires and can only be used once. Dropbox
and manual backup passwords have independent scopes.

## Device and release gates

- Check the package ID, Android API and active WebView before installing on
  a dedicated test device or profile.
- Verify document picker cancellations, process and WebView recreation,
  authorized restore, stale-review rejection and receipt bytes. Exercise
  the requested large datasets and record time, memory and disk use.
- Exercise physical biometrics, including failure, cancellation, expiry,
  app lock and preference changes.
- Restore representative historical backups, exercise authorized live
  Dropbox on the isolated registration, and confirm destructive resets
  require confirmation.
- Validate a production-signed in-place upgrade and obtain separate
  approval before raising the production minimum SDK or enabling Dropbox.

See the [CardNest validation report](BACKUP_VALIDATION.md) for the executed checks and APK hashes.
