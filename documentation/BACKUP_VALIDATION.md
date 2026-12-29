# CardNest Backup UI Suite 22.3.2 validation

CardNest 1.3.0 uses the published Backup UI Suite 22.3.2 and Maven Central 1.6.1. Android API 26 is the approved production minimum. The review branch starts from the previously reviewed integration at `8f2e24d6b3aaa7b0cda963104831619c58d0898b`.

## Dependency and architecture checks

- `npm ls` resolves one copy of `@ng-ar/backup-ui`, `@ng-ar/backup-core`, `@ng-ar/manual-backup` and `@ng-ar/dropbox-sync`. Each is at 22.3.2. Only Backup UI is direct. The lockfile records the registry integrity values for all four.
- `npm audit signatures` verified 823 registry signatures and 233 attestations. The production audit reports five moderate and two high findings in both lockfiles. The complete audit reports 62 findings in both lockfiles, with slight metadata changes to two development advisories. It added no affected package names.
- Gradle verifies the 1.6.1 Dropbox artifact and Sync Core on each bridge's debug and release compile classpaths, plus Sync Crypto on the application debug and release runtime classpaths. The SHA-256 values match the published Maven archives.
- The removed code includes the CardNest backup service, legacy decoder and Capacitor JSON importer, the backup delivery component, Settings backup dialogs and the API 24 native picker/share implementation. CSV and PDF export remain available.
- The host keeps its PIN/app-lock integration, SQLite format, receipt validation, replacement transaction and post-restore refresh. The published components manage backup state, recovery UI, encoding, credentials, transfers, file selection and restore review.

| Maven Central archive    | SHA-256                                                            |
| ------------------------ | ------------------------------------------------------------------ |
| `dropbox-sync-1.6.1.aar` | `b26ea6ee9bef1bab1365c61ee3ea7ca4890815110318932117e1d2c1f200e653` |
| `sync-core-1.6.1.jar`    | `a36ec2e91659f847270d6f2e58f6fe31724fd9f8962dfc7cc2874d8860f13fa2` |
| `sync-crypto-1.6.1.jar`  | `3911dc784fb2b48b9fbc58464b11777eb2cb653b1d3cb7341afc357322065860` |

## Executed checks

- All 1,234 Angular tests passed across 76 suites. Angular lint passed.
- Web production and isolated Android WebView production builds passed. Angular reported the initial bundle and one existing component style warning. The initial bundle remains below the error threshold.
- Desktop and mobile Chromium downloaded authenticated, compressed `.bkcn` backups through the browser download fallback and completed the restore and app reload. The runs used fresh synthetic browser storage. Scoped AXE checks found no WCAG A or AA violations in either layout.
- The Android JVM run passed 182 tests across ten suites. The isolated debug APK, instrumentation APK and minified release APK assembled successfully. Android lint reported 49 warnings and zero errors. The generated production shell passed all ten Android isolation checks.
- The pinned upstream [document-lifecycle workflow](https://github.com/actionanand/angular-lib-demo/blob/43d1e5e7cb55c48929155b31767a54d234712559/.github/workflows/dropbox-sync-android.yml) passed all six document lifecycle checks, file staging and the separate process-death and orphan-recovery checks.
- The hosted-test configuration passed 15 tests. The static SMS fixture check passed 70 synthetic fixtures. The web build passed the SMS isolation check across 42 JavaScript bundles.

- API 35 passed all three CardNest instrumentation tests on the final isolated debug APK. The local Dropbox demonstration authenticated and uploaded a file-backed archive, rejected an incorrect password, and applied the reviewed backup through the native SQLite transaction. The stale-review case also exercised a transaction row larger than Android's CursorWindow.
- The API 35 CardNest WebView returned from a cancelled system document picker, saved a compressed and encrypted backup in Downloads, reopened it through the actual provider, and reloaded after the confirmed restore.

## Isolated APK

| Item                          | Value                                                              |
| ----------------------------- | ------------------------------------------------------------------ |
| Package                       | `com.actionanand.cardnest.app.backupvalidation`                    |
| Version                       | `1.3.0`, versionCode `55`                                          |
| SDKs                          | Min. 26, compile and target 36                                     |
| Debug APK SHA-256             | `daa0a80f896722ef360faa9790d7ed515fcf77c86066bce67575e89e79072a96` |
| Minified unsigned APK SHA-256 | `3bfaec647e86ed46cc862d2266ec52d36e7a3e6113e07765e4b08b1ff2664e0b` |
| Instrumentation APK SHA-256   | `827975f289319a84d82c30493e91aa473a49c7411aa5ebe1e261071ac0d760f8` |

The debug APK signature verified and the manifest contains neither SMS permission. The isolated CI job uploads the APKs, manifest information and checksums.

## Native instrumentation

Use the isolated APK and instrumentation APK. Install only in a test emulator or device profile. The tests create synthetic SQLite databases from CardNest's migrations. They exercise the published Maven file codec, the CardNest host adapter, and a local Dropbox demonstration provider. They never use a live account.

```sh
adb install -r android/app/build/outputs/apk/debug/app-debug.apk
adb install -r android/app/build/outputs/apk/androidTest/debug/app-debug-androidTest.apk
adb shell am instrument -w -e class com.actionanand.cardnest.app.CardNestBackupDeviceTest \
  com.actionanand.cardnest.app.backupvalidation.test/androidx.test.runner.AndroidJUnitRunner
```

Add `-e ledgerMiB 64`, `129` or `192` to repeat the larger fixtures. The fixture compares the full authenticated payload SHA-256, individual receipt hashes and all 10,000 transaction identities after restore. PSS and staging bytes are sampled. These are native headless measurements. The Manual Backup WebView still has a separate Blob and JSON memory boundary.

### API 35 measured round trips

Each clean run restored 10,000 transactions, checked the payload SHA-256 and checked every attached synthetic JPEG. The authenticated output and restore handle were closed and the consumed CardNest review file was removed. Sampled workspace bytes include the fixture database and staged input and output copies.

| Target MiB | Original bytes | Stored bytes | Reduction | Backup ms | Restore ms | Peak PSS KiB | Peak workspace bytes | Receipt count |
| ---------- | -------------- | ------------ | --------- | --------- | ---------- | ------------ | -------------------- | ------------- |
| 64         | 67,551,132     | 48,458,719   | 28.3%     | 24156     | 11825      | 161102       | 414682135            | 670           |
| 129        | 137,446,066    | 100,787,289  | 26.7%     | 32374     | 24855      | 347808       | 850675847            | 1394          |
| 192        | 205,301,449    | 151,588,296  | 26.2%     | 55441     | 33730      | 339853       | 1273850649           | 2097          |

| Target MiB | Payload SHA-256                                                    | Sample receipt SHA-256                                             |
| ---------- | ------------------------------------------------------------------ | ------------------------------------------------------------------ |
| 64         | `facef5bb26dde3169b7ebb1f97bec7b54b438f78e406843185ea2698ed8f8229` | `65b7d0bba8491ea4523828fce9141635c3cfe6f3f87be437478b3d9284289ca5` |
| 129        | `794c14102faf9dfb88b2b80fb133316899f5478cfd6e7fbbc265e72eb330cc58` | `6198ac0a8f10ac18f93c44b3f0a36bc6184e3d4a5613e530ece964da1d279e41` |
| 192        | `1b1f61e2ab26e895dda9a5ba8bf341399287f110150dd64df7cfd8e61de0633a` | `f37cdce0b252780a3a5d0195dc8d9f734743bd1da9e9e661406175ee53f87040` |

The final APK runs preserved all 4,161 individual receipt hashes in the `api35-64.tsv`, `api35-129.tsv` and `api35-192.tsv` evidence manifests. Their SHA-256 values are recorded alongside the files.

### API 26 headless

All three native instrumentation tests passed on API 26, including the 10,000-transaction encrypted fixture, the offline native Dropbox round trip and the stale-review and revocation case. The emulator ships Chrome WebView 69.0.3497.100, outside the Angular 22 browser baseline. The API 26 WebView UI suite was skipped. API 35 used WebView 124.0.6367.219 and passed the actual document-provider smoke test.

### Retries and disk use

The initial unrestricted Angular run had 16 failures, including several worker timeouts and outdated backup fixtures. The final two-worker run passed all 1,234 tests. Android compilation and test setup retries corrected the Kotlin classpath, app instrumentation scope and synthetic fixture setup. WSL2 was restarted once during the large-run retries. The final JVM, headless and large device runs had zero test failures.

WSL disk use increased from approximately 46 GiB to 47 GiB. Available space on the Windows drive went from about 171 GiB to 168 GiB. Validation reused the existing SDK, Gradle cache and two AVDs, one emulator at a time for the heavy workloads. The synthetic ledger workspaces were removed, and the APKs, receipt digest manifests, logs and checksums were retained.

## Published biometric reset UI blocker

The API 35 emulator accepted an enrolled fingerprint through CardNest's normal app-unlock prompt. In the published Backup UI panel, opening Manual Backup settings can report `BUSY` for biometric reset, leaving the button disabled with “Biometric verification is unavailable.” The settings action starts a password-state refresh while the dialog observes native biometric availability. Maven reports `BUSY` while that refresh holds the credential mutex, and the bridge's preference observer has no idle notification for that mutex.

A separate upstream correction should refresh the password state before observing availability for the still-current settings dialog, or refresh a transient busy status when the credential operation settles. Its deterministic regression should hold the credential read until the availability check returns busy, release the read, and verify that the existing control recovers under the same authorization generation. CardNest keeps the published packages and their native policy.

In an isolated diagnostic, delaying only the availability query until after the password refresh returned `AVAILABLE`. The actual system prompt accepted cancellation and authenticated an enrolled fingerprint before opening the existing reset dialog. The library rejected the proof after 61 seconds while the host stayed authorized. A fresh fingerprint proof then updated the test backup password. This diagnostic did not change CardNest or the published packages.

## Review commands

Run these from the Linux-filesystem feature checkout in WSL2.

```sh
git pull --ff-only
nvm use
npm ci
npm ls @ng-ar/backup-ui @ng-ar/backup-core @ng-ar/manual-backup @ng-ar/dropbox-sync
npm run lint
npm test -- --watch=false
```

Use [Backup & Restore configuration](DROPBOX_CONFIGURATION.md) to generate and test Android assets. Follow the isolated package ID checks before installing the debug APK.

## Release gates

- Verify CardNest-specific background lock and reauthorization during document-provider handoffs, activity recreation and process recovery beyond the upstream lifecycle checks.
- Resolve the published biometric settings race and validate physical-device biometric reset, an approved live Dropbox account, and a representative production-signed in-place upgrade.
- Obtain independent approval before merging, deploying, enabling production Dropbox or publishing an Android release.

[CardNest Backup & Restore configuration](DROPBOX_CONFIGURATION.md)

## Changed files

| Change   | Repository path                                             |
| -------- | ----------------------------------------------------------- |
| Modified | `.github/workflows/android-backup-validation.yml`           |
| Modified | `.github/workflows/android-build.yml`                       |
| Modified | `.github/workflows/android-sms-test.yml`                    |
| Modified | `README.md`                                                 |
| Modified | `android-version.json`                                      |
| Modified | `capacitor.config.ts`                                       |
| Modified | `documentation/ANDROID.md`                                  |
| Modified | `documentation/BACKUP_VALIDATION.md`                        |
| Modified | `documentation/DATABASE_SCHEMA.md`                          |
| Modified | `documentation/DROPBOX_CONFIGURATION.md`                    |
| Removed  | `documentation/SETTINGS_BACKUP_DELIVERY_VALIDATION.md`      |
| Modified | `documentation/SMS_SYNC.md`                                 |
| Modified | `documentation/USER_STARTER_GUIDE.md`                       |
| Modified | `documentation/WEB_SQLITE_INDEXEDDB_INSPECTION.md`          |
| Modified | `native/android/backup/CardNestBackupApplication.kt`        |
| Added    | `native/android/backup/CardNestDropboxData.kt`              |
| Added    | `native/android/backup/testing/CardNestBackupDeviceTest.kt` |
| Modified | `package-lock.json`                                         |
| Modified | `package.json`                                              |
| Removed  | `scripts/patch-android-backup-validation.mjs`               |
| Added    | `scripts/patch-android-backup.mjs`                          |
| Modified | `scripts/patch-android-export.mjs`                          |
| Modified | `scripts/patch-android.mjs`                                 |
| Modified | `scripts/verify-android-sms-integration.mjs`                |
| Added    | `scripts/verify-backup-maven.gradle`                        |
| Removed  | `scripts/verify-backup-sharing.mjs`                         |
| Modified | `src/app/app.routes.ts`                                     |
| Modified | `src/app/core/app-version.ts`                               |
| Added    | `src/app/core/data/backup-fixture.testing.ts`               |
| Added    | `src/app/core/data/backup-schema.ts`                        |
| Modified | `src/app/core/data/bank-cash-tracking.integration.spec.ts`  |
| Modified | `src/app/core/data/sqlite-backup.integration.spec.ts`       |
| Modified | `src/app/core/data/sqlite-database.spec.ts`                 |
| Modified | `src/app/core/data/sqlite-database.ts`                      |
| Removed  | `src/app/core/services/backup.service.spec.ts`              |
| Removed  | `src/app/core/services/backup.service.ts`                   |
| Removed  | `src/app/core/services/legacy-backup-decode.ts`             |
| Modified | `src/app/core/services/native-backup-access.ts`             |
| Modified | `src/app/features/backup/backup.routes.ts`                  |
| Modified | `src/app/features/backup/backup.spec.ts`                    |
| Modified | `src/app/features/backup/backup.ts`                         |
| Modified | `src/app/features/backup/card-nest-backup.ts`               |
| Removed  | `src/app/features/backup/testing/legacy-fixtures.ts`        |
| Added    | `src/app/features/backup/testing/synthetic-receipts.ts`     |
| Modified | `src/app/features/help/help.ts`                             |
| Modified | `src/app/features/settings/settings.html`                   |
| Modified | `src/app/features/settings/settings.spec.ts`                |
| Modified | `src/app/features/settings/settings.ts`                     |
| Removed  | `src/app/shared/backup-delivery-dialog.ts`                  |
| Modified | `src/environments/dropbox.config.ts`                        |
| Modified | `src/environments/environment.model.ts`                     |
