# CardNest Backup UI Suite validation

## 22.3.4 upgrade

The upgrade starts at commit `1ce7d8fec91a8a6c4f599bab90cfd63bf93df6c7` and uses only `@ng-ar/backup-ui@22.3.4` as a direct Backup Suite dependency. npm resolves Backup Core, Manual Backup and Dropbox Sync transitively at 22.3.4. CardNest 1.3.0 keeps Android minimum SDK 26, compile and target SDK 36, and the existing combined zoneless panel.

The four official npm registry archives match the reviewed upstream manifest. The npm website README metadata mismatch is tracked separately from archive integrity. Each downloaded archive contains its package README. Both published Capacitor bridges declare Maven Central 1.6.2. The CardNest verifier checks both bridges' debug and release compile classpaths, the app's debug and release runtime classpaths, and the original Maven artifacts below.

| Release archive                  | SHA-256                                                            |
| -------------------------------- | ------------------------------------------------------------------ |
| `ng-ar-backup-core-22.3.4.tgz`   | `cfb1b29a1d074239f46cb27fbb356c47843a728c665b3e461953c4c3f1d94961` |
| `ng-ar-backup-ui-22.3.4.tgz`     | `a56295bc2cb89c75481db674123b0ca87500bdde379bf599f5178fd31b7fead4` |
| `ng-ar-dropbox-sync-22.3.4.tgz`  | `2a83a08e9b28f3b9ac2785edede11b68e4e28471a643f9272a714e1d656999b4` |
| `ng-ar-manual-backup-22.3.4.tgz` | `7438adfda770d9cb1d63593dccab60b551aa74181ad29b9b2ad0e6410724180b` |
| `dropbox-sync-1.6.2.aar`         | `ce19f30113c00dad58893ddd789dd3bc2842264ca17ab0b203aca746bbd30eaf` |
| `sync-core-1.6.2.jar`            | `a36ec2e91659f847270d6f2e58f6fe31724fd9f8962dfc7cc2874d8860f13fa2` |
| `sync-crypto-1.6.2.jar`          | `3911dc784fb2b48b9fbc58464b11777eb2cb653b1d3cb7341afc357322065860` |

The clean Linux install and registry audit verified 823 signatures and 233 attestations. The upgrade passed all 1,259 Angular tests in 76 suites, Angular lint, the production web build and web SMS isolation. On desktop and mobile, Chromium passed the scoped AXE scans and created and restored the encrypted compressed .bkcn archive. The browser also restored an Android archive from the previous release. The CardNest Android and SMS workflows cover the upgrade branch.

The upstream 22.3.4 fixture passed all six document-lifecycle cases, recovered waiting-notification reconciliation and dismissal, host authorization retirement, interrupted-transfer recovery and WorkManager execution with synthetic data. Maven 1.6.2 owns the waiting-notification observer and its backoff. CardNest keeps its existing host authorization and SQLite responsibilities. [Pinned upstream fixture run](https://github.com/actionanand/angular-lib-demo/actions/runs/52816446748), [Maven release notes](https://github.com/actionanand/ar-dropbox-sync/releases/tag/1.6.2).

Review this feature branch from a Linux-filesystem checkout with the repository's Node and npm versions.

```sh
git fetch origin feature/backup-ui-22-3-4
git switch feature/backup-ui-22-3-4
git pull --ff-only origin feature/backup-ui-22-3-4
git rev-parse HEAD
git ls-remote origin refs/heads/feature/backup-ui-22-3-4
git status --short
git diff --check 1ce7d8fec91a8a6c4f599bab90cfd63bf93df6c7..HEAD
nvm use
test "$(node -p process.platform)" = linux
npm ci
npm ls @ng-ar/backup-ui @ng-ar/backup-core @ng-ar/manual-backup @ng-ar/dropbox-sync
```

## Historical 22.3.3 and Maven 1.6.1 evidence

CardNest 1.3.0 uses npm Backup UI Suite 22.3.3 and Maven Central 1.6.1. The SMS re-approval fix starts from reviewed commit `dbc556dc58a0153cbf89e73d9f06d1d45f6f07b8`. The production minimum remains API 26, with compile and target SDK 36. The isolated application is `com.actionanand.cardnest.app.backupvalidation`, versionCode 55. It has a private database, separate backup namespace and Dropbox disabled. The production Dropbox flag remains disabled.

## Published artifact identity

The npm install uses one direct dependency, `@ng-ar/backup-ui@22.3.3`, and one exact 22.3.3 installation of each engine and core. All four registry tarballs matched the reviewed manifest. npm verified 823 registry signatures and 233 attestations. The hardening changes keep the dependency declarations and lockfile from the reviewed commit.

| Registry archive                 | SHA-256                                                            |
| -------------------------------- | ------------------------------------------------------------------ |
| `ng-ar-backup-core-22.3.3.tgz`   | `7256c66b9323bbfef36c83b35b0c38b7061d1ed0162052529db7f77194270b02` |
| `ng-ar-backup-ui-22.3.3.tgz`     | `c7f9bfaed6e0586d7e040a9e0029148af376b3091ebc4b736baa9fdfcc7234e4` |
| `ng-ar-dropbox-sync-22.3.3.tgz`  | `54e6955645b7ee58014e45b8f1b72643cc92f8331f74968ece209bc53ce3bb2a` |
| `ng-ar-manual-backup-22.3.3.tgz` | `c267ddd93e258cfe8da33ebf7d5b7cbedb328a4c04f4c896ef0e122aec56a7de` |

The published Maven archives must match these SHA-256 values. `verifyBackupMaven` checks both bridges' debug and release compile graphs and the application runtime graphs.

| Maven Central archive    | SHA-256                                                            |
| ------------------------ | ------------------------------------------------------------------ |
| `dropbox-sync-1.6.1.aar` | `b26ea6ee9bef1bab1365c61ee3ea7ca4890815110318932117e1d2c1f200e653` |
| `sync-core-1.6.1.jar`    | `a36ec2e91659f847270d6f2e58f6fe31724fd9f8962dfc7cc2874d8860f13fa2` |
| `sync-crypto-1.6.1.jar`  | `3911dc784fb2b48b9fbc58464b11777eb2cb653b1d3cb7341afc357322065860` |

## CardNest changes

- Both adapters classify wallets using shared SQLite logic. Fifteen regular active wallets plus FASTag or archived wallets are accepted. A sixteenth regular active wallet or a malformed classification is rejected.
- Both adapters validate receipt ownership and inline bytes before delivering or applying portable backups. Android reads wide receipt columns in smaller pieces for Manual Backup and separately from the cursor for headless Dropbox. The WebView builds the snapshot Blob in batches and hashes fixed-size slices. Android also pages the initial and transactional ledger reads when receipts exceed the SQLite bridge budget. Recurring initialization skips the ledger read when no card rule is due. The legacy cache limits transient JSON serialization.
- Both adapters share the portable format, table allowlist, device-local preferences, category catalog data and reconciliation SQL, split defaults, bank activity reconciliation and parking retention. Category-alias reconciliation retains the primary budget and records the original settings.
- The previous restore imported SMS rows without usable evidence and replaced local records while leaving their scan position in place. Both adapters now keep local SMS and bank discovery state and ignore incoming legacy discovery rows. They maintain verified local financial links across restore and flag missing or replaced targets for review in the same SQLite transaction. Scoped Android message identities prevent provider ID collisions. The browser omits SMS navigation and controls.
- The previous native authorization call could capture the current grant after it was queued. CardNest creates a single-use request on the originating activity before dispatch, retires it on revocation or activity replacement, fences credential writes and checks the captured generation at SQLite commit. A stale JavaScript result can cancel only its own ticket.
- The receiving device's full card numbers and CVVs cannot be safely matched from a backup's IDs and masked values alone. Both adapters use the published restore review to warn that these details require re-entry after replacement. Aborted or failed transactions preserve them.
- Push validation covers the default development branch, `main-github`, `main-android` and this feature branch. Relevant pull requests and manual dispatch are enabled. The workflow builds one shared APK pair for the two API test jobs and cancels superseded runs within each branch or pull request.
- Android Manual Backup uses the current native authorization generation to commit the existing SQLite transaction. Native Dropbox commits a local dataset generation with the new ledger. Stale WebView writes are rejected inside the SQLite transaction. The root app receives the native restore notification regardless of the backup route or access grant.
- Removed the post-restore SMS discovery reset, the route-owned native refresh listener, the whole-string snapshot export and redundant wallet-limit helper. The existing API 24 backup fallbacks and historical .cnbak decoding remain retired. Backup UI handles credentials, biometric proofs, file I/O, encryption, remote consent, transfer and scheduling.

## npm advisories

The clean install recorded 62 affected package entries including development tooling. The production dependency graph has seven affected entries (five moderate and two high). The lockfile is byte-identical to the reviewed commit, so the integration adds no dependency exposure. Angular SSR, router and HTTP transfer cache advisories do not exercise CardNest's static client and WebView configuration. The Angular core and compiler host-binding advisory applies to versions present in the runtime dependency graph and remains open. Zod resolves through Angular Forms and development tools. CardNest calls no Zod collection validators and the production build emitted no Zod error marker. The hosted audit count still includes the package. [Angular host bindings](https://github.com/advisories/GHSA-hh8m-fm6v-7cvg), [Angular HTTP transfer cache](https://github.com/advisories/GHSA-p297-fm68-3q8c), [Angular SSR matrix parameters](https://github.com/advisories/GHSA-ff3f-86qr-9cv3), [Angular SSR route matching](https://github.com/advisories/GHSA-62vg-58rm-qff7), [Angular SSR query parameters](https://github.com/advisories/GHSA-57xq-rjx2-v5xh), [Zod collections](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5).

## SMS re-approval validation\n\nThe real SQLite integration reproduced the unique candidate constraint failure when re-approving after removal or matching after replacement. The unchanged-target case passed before the fix. The approval paths now share one guarded audit write. An explicit review can update a retired audit row with the validated target. An active reconciliation keeps its link and its row identity. The candidate and associated financial writes commit with that decision.\n\nThe regressions cover normal purchases, matching, FASTag funding and tolls, funded wallet loads, bank balance changes, explicit evidence, and concurrent re-approval. They also cover cancellation, rollback, unchanged targets, and preservation of local evidence when an incoming archive has the same provider ID. Android instrumentation checks the same restored decision and retained audit identity after repeated restores.\n\nAll 1,259 Angular tests in 76 suites and Angular lint passed for this correction. The production-build regression suite includes the 10,000-transaction portable receipt round trip.

## Previous backup hardening validation

- The complete Angular run passed 1,252 tests across 76 suites. The production web build passed the SMS exclusion check.
- Clean Linux Node 24.16.0 and npm 11.13.0 installation verified the four package archives and 823 registry signatures. Android Gradle verified Maven 1.6.1 across the two published Capacitor bridges and runtime graphs.
- The local Android debug, instrumentation and minified unsigned release builds completed. Android lint and 182 JVM tests passed. All seven isolated instrumentation tests passed on emulator API 26 and API 35, including queued authorization, activity ownership, delayed SQLite commit, local SMS reconciliation, the protected-card warning and rollback.
- Chromium desktop and mobile each passed the scoped Backup & Restore AXE run and used the published panel to create and restore an authenticated compressed .bkcn. Both layouts displayed the protected-card warning and excluded Android SMS navigation.
- The production SMS variant compiled separately and passed all ten Android regeneration and isolation checks. The Dropbox configuration tests passed all 15 cases and the fixture tool verified the 70 supplied synthetic SMS messages.
- The API 26 emulator uses Chrome WebView 69. Its results cover the native engine and SQLite. A supported API 26 WebView remains a separate UI release gate.

The hardening build completed fresh API 35 native file round trips with 10,000 synthetic transactions per sample. The test compared the full original and decoded SHA-256, checked every JPEG receipt, compared restored rows and confirmed the review staging file was deleted.

| Fixture | Portable bytes | Encrypted bytes | Backup / restore | Peak app PSS |   Peak test staging | Exact receipts |
| ------- | -------------: | --------------: | ---------------- | -----------: | ------------------: | -------------: |
| 64 MiB  |     67,551,132 |      48,458,719 | 20.0 / 13.1 s    |  164,008 KiB |   414,682,135 bytes |            670 |
| 129 MiB |    137,446,066 |     100,787,289 | 35.8 / 37.0 s    |  231,774 KiB |   850,675,847 bytes |          1,394 |
| 192 MiB |    205,301,449 |     151,588,296 | 48.9 / 37.5 s    |  297,149 KiB | 1,273,850,649 bytes |          2,097 |

Peak staging includes simultaneous copies retained by the test harness. These measurements are for the native adapter. The Manual Backup WebView still needs room for the full decoded JSON during preview and apply.

## Independent review baseline validation

The following results record the earlier independently reviewed build.

- All 1,243 Angular tests passed across 76 suites. The affected integration tests include cross-restore through the browser test transport, cancellation at the native commit boundary, stale SQLite writers, active FASTag parity, receipt completeness and SMS sanitization.
- The pinned upstream Angular release `c087933ecd4f6090e16b617670ca3cd667956007` passed all six native document-lifecycle checks, file staging, process-death, concurrent ownership and orphan recovery.
- The Android JVM run passed 182 tests across ten suites. Debug, Android instrumentation and minified unsigned release builds compiled. Android debug lint had no errors. Gradle verified the exact Maven 1.6.1 artifacts on both native bridges.
- Desktop and mobile Chromium saved and restored authenticated compressed .bkcn files through the published UI. Both scoped AXE runs passed. The web build and browser smoke test excluded Android SMS navigation, controls and native integrations.
- The configuration suite and synthetic SMS fixture checks passed. The SMS test APK's exact manifest allowlist accounts for the Maven 1.6.1 network state and foreground data-transfer permissions.

- All five CardNest instrumentation tests passed on API 35. They include the captured-generation regression, wallet limit and category reconciliation, and encrypted Manual and native Dropbox cross-restore through the local demonstration provider.
- API 35 WebView 124 returned from a cancelled system document picker, saved and restored an encrypted Android archive, and restored a browser-generated archive through the system picker. CardNest reloaded after both confirmed replacements.
- On API 35 the genuine Android fingerprint prompt authenticated Manual Backup reset. Cancelling kept the password dialog closed. An expired proof did not change the credential, and fresh authentication completed the reset.

## Independent review baseline capacity

The API 35 headless round trips restored 10,000 synthetic transactions in each case. The test verifies the full decoded SHA-256, individual receipt hashes and deletion of the host's staged review. Peak staging includes the fixture's simultaneous test copies. Java heap and WebView renderer memory were outside these native measurements.

| Fixture | Portable bytes | Encrypted bytes | Backup / restore | Peak app PSS |   Peak test staging | Receipts |
| ------- | -------------: | --------------: | ---------------- | -----------: | ------------------: | -------: |
| 64 MiB  |     67,551,132 |      48,458,719 | 24.8 / 16.1 s    |  161,414 KiB |   414,682,135 bytes |      670 |
| 129 MiB |    137,446,066 |     100,787,289 | 42.4 / 32.2 s    |  228,065 KiB |   850,675,847 bytes |    1,394 |
| 192 MiB |    205,301,449 |     151,588,296 | 72.2 / 48.3 s    |  295,897 KiB | 1,260,754,000 bytes |    2,097 |

The synthetic browser and Android picker archives decoded to the same 7,341-byte SQLite payload across all 45 tables. Both published codecs authenticated the payload.

A local synthetic Dropbox provider can exercise the native adapter without using a live account. Live Dropbox, supported API 26 WebView, physical device and production-signed upgrade results require separate evidence.

The public WebView adapter contract receives a decoded Blob. CardNest still parses the full restore JSON for preview and validation. Native file chunking reduces bridge transfer allocations while the WebView restore still needs sufficient memory for the decoded ledger. The browser's stored and decoded limits are 64 MiB each. Both Android engines use limits of 256 MiB each.

## Isolated APK and release gates

CI uploads the isolated debug and instrumentation APKs, manifest and SHA-256 manifest from the exact feature commit. Install only in an emulator or device profile reserved for synthetic validation. Check the APK package, minimum SDK, SMS permission exclusions and signing certificate before installation.

Before production release, validate a signed in-place upgrade with retained data and credentials on authorized physical Android devices. Use a dedicated Dropbox App Folder account and the isolated namespace to check OAuth and callback registration, Manual and Dropbox biometric reset, proof expiry and reauthentication, history, scheduling, transfer recovery and retention. Verify that a locked PIN-protected installation cannot run scheduled backups. Repeat cross-restore cases with matching synthetic ledgers and compare receipts and normalized rows. The feature push does not approve these release gates.

## WSL2 review

```sh
git fetch origin feature/backup-ui-22-3-3
git switch feature/backup-ui-22-3-3
git pull --ff-only origin feature/backup-ui-22-3-3
git rev-parse HEAD
git ls-remote origin refs/heads/feature/backup-ui-22-3-3
git status --short
git diff --check dbc556dc58a0153cbf89e73d9f06d1d45f6f07b8..HEAD
nvm use
test "$(node -p process.platform)" = linux
npm ci
npm ls @ng-ar/backup-ui @ng-ar/backup-core @ng-ar/manual-backup @ng-ar/dropbox-sync
npm test -- --watch=false
npm run lint
```

For build, Maven verification and isolation commands, see [Backup & Restore configuration](DROPBOX_CONFIGURATION.md). To rerun headless ledger tests after installing the isolated APKs, use the Android instrument runner with the class `com.actionanand.cardnest.app.CardNestBackupDeviceTest`. Set `-e ledgerMiB 64`, `129` or `192` for a large native file test.
