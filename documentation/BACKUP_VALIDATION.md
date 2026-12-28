# Backup UI Suite 22.3.1 validation

This work is on the isolated WSL2 branch `feature/backup-ui-22-3-1`, based
on `61253b6a6ad638d4b2bc46d4e263e26706f29b99` from the remote
`feature/dropbox-sync`. The remote `main` tip was already an ancestor.
The branch stays local while Android Dropbox and release validation are open.

## Integrated paths

- Web uses the published Backup & Restore panel, Manual Backup and the
  isolated browser Dropbox configuration. The original Dropbox callback
  route remains available. Production Dropbox stays disabled.
- The shared Angular adapter exports a stable SQLite snapshot, reviews the
  decoded data and checks the ledger revision and app authorization inside
  the replacement transaction. Receipt bytes and supported legacy
  `.cnbak` envelopes use the same review path.
- The API 26 candidate uses the published manual file transport and the
  Maven authorization coordinator. The Android host checks the existing PIN
  verifier and reads the existing biometric preference from the app's
  SQLite database. CardNest keeps the original local backup flow in the
  regular API 24 build.
- The old browser Dropbox page, pilot authorization/session, read-only
  adapter and its unreferenced pilot assets were removed. CardNest keeps
  the host PIN and theme integration, the portable SQLite schema and
  transaction, the import-only historical decoder, and the API 24 file
  transport until a release changes Android compatibility.

## Executed checks

| Check                                        | Result                                                                                                                   |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| Angular unit and integration tests           | 1,251 passed, 0 failed, 0 skipped across 77 files                                                                        |
| Angular lint and application TypeScript      | Passed                                                                                                                   |
| Production Angular and Android frontends     | Built successfully with existing bundle-budget warnings                                                                  |
| Chromium production smoke test               | Opened the Settings route and callback, switched themes and had zero axe violations in the initial light and dark panels |
| Web SMS isolation and Zone.js                | No Android SMS runtime in 42 production JS files. No Zone.js dependency or bundle runtime markers                        |
| Existing SMS fixture verification            | 70 synthetic fixture entries passed                                                                                      |
| GitHub environment replacement               | 15 passed, 0 failed, 0 skipped                                                                                           |
| API 24 Android generation and legacy sharing | 12 passed, 0 failed, 0 skipped                                                                                           |
| API 26 isolated generation                   | Verified app ID, test namespace, plugin allowlist, min SDK, and absence of SMS permissions                               |
| Android debug JVM tests                      | 182 passed, 0 failed, 0 skipped across 10 suites                                                                         |
| npm signatures                               | All 823 installed packages verified. 233 attestations verified                                                           |
| npm production audit                         | Seven findings, five moderate and two high. Same packages and severities as the original branch                          |

The Angular tests use the real published codec, an isolated Dropbox mock
transport, and real SQLite for revision, cancellation and rollback tests.
They cover new-file password reuse, old-password retries, credential
isolation, an older SQLite schema and original version 1 and 2 `.cnbak`
envelopes created with historical CardNest encoders. No live Dropbox account
or production ledger was used.

## Synthetic host measurement

The 10,000-transaction Node/SQLite sample included cards, a wallet, a
category, preferences, and a generated JPEG photo and scan. Both receipt
hashes matched after restore. The original and decoded payload shared SHA-256
`23e617e6debca922d726e284c17979c5a89d8f4ee0fbffd47da2e09e8347f1c9`.

| Measurement                          | Result                           |
| ------------------------------------ | -------------------------------- |
| Portable SQLite JSON                 | 3,342,082 bytes                  |
| Compressed encrypted backup          | 114,174 bytes, 3.42% of original |
| Snapshot / encode / decode / replace | 173 / 416 / 566 / 822 ms         |
| Host RSS change during snapshot      | 13,611,008 bytes in this sample  |

The RSS figure is a before/after Node process sample. Device WebView memory,
Java heap, temporary Android storage and the 64/129/192 MiB receipt-heavy
cases remain unmeasured.

## Published native artifacts

| Artifact               | Maven Central SHA-256                                            |
| ---------------------- | ---------------------------------------------------------------- |
| dropbox-sync-1.6.0.aar | edb770bb83f07617e7502425f8af413305f4991a925af27ba3c1d0cebb17f2f7 |
| sync-core-1.6.0.jar    | 88d2884670f718c32980ff3548ab1a590a9eeb073ab549aabbb649f93612b67d |
| sync-crypto-1.6.0.jar  | 3911dc784fb2b48b9fbc58464b11777eb2cb653b1d3cb7341afc357322065860 |

## Isolated Android artifacts

Gradle's app runtime classpath resolved Maven Dropbox Sync, Sync Core and
Sync Crypto at 1.6.0. The isolated package is
`com.actionanand.cardnest.app.backupvalidation`, versionName `1.2.0`,
minimum API 26 and target API 36. The debug APK has a verified v2 debug
signature. Its manifest has neither SMS read nor receive permission.

| APK                                                              |      Bytes | SHA-256                                                          |
| ---------------------------------------------------------------- | ---------: | ---------------------------------------------------------------- |
| `android/app/build/outputs/apk/debug/app-debug.apk`              | 35,628,022 | d6b792f92f4f67698cc98f1c26b099908b95fe683be41d575ddf809ead8dd1dd |
| `android/app/build/outputs/apk/release/app-release-unsigned.apk` | 24,593,338 | d5c70da3a8959e3eff31f400d7866018cb4fb77ec2c55a45d7b7a9a0416629b6 |

Before validation, `df -h` reported 20 GiB used on the WSL2 filesystem
and 284 GiB used on the mounted Windows drive. After the final builds,
the same totals were 23 GiB and 291 GiB. These are filesystem-wide samples.
The task-local JDK, SDK and Gradle distributions occupied approximately
1.1 GiB. The build reused the existing Gradle dependency cache and did
not create emulator images.

## Release readiness

The native Dropbox SQLite adapter and application registration are still
open. Android Dropbox scheduling, retention, durable recovery and
destructive reset remain unverified. API 26 and API 35 device execution,
file-picker cancellation, real biometric enrollment and expiry, original
user backup restoration, authorized live Dropbox, and production-signed
upgrade testing are release gates. The guarded suite importer retains the
receiving device's security settings and excludes device-bound card secrets.
A legacy-secret migration would require separate security review and approval.

The [configuration guide](DROPBOX_CONFIGURATION.md) covers the isolated
build and the physical-device checklist.
