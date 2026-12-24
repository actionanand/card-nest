# CardNest Dropbox configuration

The browser pilot includes the published Dropbox dependency, OAuth callback route and read-only SQLite restore preview. Native registration and actual restore remain pending. Production cloud backup remains disabled. No existing manual .cnbak backup code has changed.

## Registration

Create a scoped Dropbox app with App Folder access named CardNest, and grant account_info.read, files.metadata.read, files.content.read and files.content.write. Register exactly:

- https://actionanand.github.io/card-nest/dropbox/callback
- http://localhost:3028/dropbox/callback

The browser uses OAuth PKCE. The native Android SDK will use db-<app key> instead. The browser pilot implements the callback route and uses the Pages 404 entry point to preserve the authorization query.

The actual authorized Dropbox root is determined by the registration, not by the environment name. The API paths are relative to that root. CARDNEST_APP_NAME is the common display name, Capacitor app name and backup filename prefix. Namespaces and directories are stable identities, not dynamically derived from a display name.

## Settings

| Setting                | Production                | Development                    |
| ---------------------- | ------------------------- | ------------------------------ |
| Namespace              | cardnest                  | cardnest-test                  |
| Managed directory      | /cardnest-managed-backups | /cardnest-managed-test-backups |
| Enabled                | false pending approval    | only with a valid supplied key |
| Extension              | bkcn                      | bkcn                           |
| Retention target       | 2                         | 2                              |
| Scope                  | managed-directory         | managed-directory              |
| Stored backup limit    | library default           | library default                |
| Decoded snapshot limit | library default           | library default                |
| Password protection    | required                  | required                       |
| Schedule               | manual                    | manual                         |

This is the intended native retention policy. The Angular browser transport is append-only, so its runtime config omits retention count and scope.

## Environment placeholders

Each concrete environment contains a visible `appKey: 'DROPBOX_APP_KEY_PLACEHOLDER'`
inside `dropboxSync: createDropboxEnvironment({ ... })`. This follows Ping Metric's
`PASSWORD_HASH_PLACEHOLDER` approach: edit the value directly for local use, and
let an explicit CI step replace the placeholder before a hosted build.

| File                                           | Used by                                                   | How the key is supplied                                          |
| ---------------------------------------------- | --------------------------------------------------------- | ---------------------------------------------------------------- |
| `src/environments/environment.development.ts`  | `npm run develop`, default `ng serve`, development builds | Replace `DROPBOX_APP_KEY_PLACEHOLDER` locally                    |
| `src/environments/environment.production.ts`   | Normal production and Android builds                      | CI replacement from `DROPBOX_APP_KEY`, or an explicit local edit |
| `src/environments/environment.dropbox-test.ts` | Explicit hosted test build (`production,dropbox-test`)    | CI replacement from `DROPBOX_APP_KEY`, or an explicit local edit |

`environment.ts` re-exports the concrete production environment. Angular replaces
that entry point for development and hosted-test builds. Edit the matching concrete
file above, rather than adding a separate value to the re-export file.

Unreplaced placeholders, empty values and malformed keys leave Dropbox disabled.
The factory accepts a 15-character lowercase alphanumeric app key and trims
surrounding whitespace. A configured key does not override `enabled: false`:
normal production remains gated, while development and hosted testing use the
isolated `cardnest-test` namespace and directory.

### Local development

In `src/environments/environment.development.ts`, change only the placeholder value:

```ts
dropboxSync: createDropboxEnvironment({
  appKey: 'YOUR_ACTUAL_DROPBOX_APP_KEY', // Replace with the real App key.
  enabled: true,
  webPilot: true,
  namespace: 'cardnest-test',
  directory: '/cardnest-managed-test-backups',
  redirectUri: 'http://localhost:3028/dropbox/callback',
}),
```

Then run from the repository root:

```bash
npm ci
npm run develop
```

Open `http://localhost:3028/dropbox`. No exported variable, generated TypeScript
file or configuration command is required. Stop an existing dev server before
restarting with the new configuration. `npm ci`, lint and tests no longer change
the key you edited. Direct `npx ng serve --port 3028` works the same way. `npm start`
defaults to port 4200; use port 3028 or separately register/configure the matching
redirect URI.

The environment files are tracked, so your key edit appears in `git diff`. Keep
`DROPBOX_APP_KEY_PLACEHOLDER` in committed source. Unlike the former ignored local
file, a direct environment edit can need resolving when a later pull changes the
same file.

**Migration from the previous setup:** `.env.dropbox.local`, an exported
`DROPBOX_APP_KEY`, and `dropbox-key.generated.ts` are no longer read by the app or
normal npm commands. Copy your App key into the selected environment file. Legacy
local files remain ignored so an old value cannot be accidentally added to Git.

### CI and production builds

Keep the repository Actions secret named `DROPBOX_APP_KEY`. The Pages workflow
runs `npm run configure:dropbox` explicitly after dependency installation and
before building. That script replaces the `appKey` placeholder in both production
and hosted-test environments. It leaves development untouched, validates the key
and both placeholders before writing, and never prints the value. Missing or
invalid keys, or placeholders that have already been replaced, fail the CI step.
Use a clean checkout for each injection.

The Pages build command remains:

```bash
npm run build:gh -- --configuration=production,dropbox-test
```

The workflow also checks that the browser JavaScript contains the supplied key
and test directory, with no unresolved Dropbox placeholder. The Android release
workflow explicitly injects a key when the secret is supplied; without a key it
can still build with Dropbox disabled. Injection itself does not enable production
cloud backup or register the native plugin.

For a local optimized test build, edit `environment.dropbox-test.ts` directly and
run the Pages command above. To exercise the CI injection instead, supply
`DROPBOX_APP_KEY` to `npm run configure:dropbox` in a checkout whose production and
hosted-test files still contain their placeholders, then build. The script's
regression tests run with `npm run test:dropbox-config` and in CI.

Use the Dropbox **App key**, not an App Secret, access token or backup password.
Environment values are compiled into the client application; the public app key
identifies the Dropbox app and is not a confidential server credential.

## Browser integration pilot

CardNest pins the published registry package `@ng-ar/dropbox-sync@22.1.0`.
Both `latest` and `angular-22` point to that version. The registry and lockfile
report this tarball integrity:

```text
sha512-Sq3Ugzx6Idlvy4I+u4ospsuU2LQ1LScc63e3LQU+GogE4Zk92h4LYY0zJS2C81/aAGhgvf9NfunxdOzOHHh2KA==
```

Settings > Backup & data > Dropbox Sync (test) opens the library panel. Its gear
opens settings. The library owns account connection, scheduling, passwords,
backup history, progress and review dialogs. CardNest supplies navigation,
its green light/dark theme and the isolated test-data acknowledgement.

The Dropbox and callback routes share one lazy service for the current page
load. The host gate starts closed. After acknowledging the dataset, enter the
application PIN if configured. Ordinary tab switches retain access, the
selected schedule and the account-scoped password. The library only schedules
while the browser is visible and connected. Navigating within CardNest keeps
the service and dismisses open dialogs.

An actual CardNest lock, including Lock when app enters background when a PIN
is configured, closes the host gate. It cancels work and clears the library's
in-memory browser credentials and review state. Explicitly locking Dropbox,
disconnecting the account or replacing the SQLite dataset also closes the
gate. Dataset changes require a fresh test acknowledgement. The app PIN
authorizes local access and is separate from the backup password.

OAuth reloads CardNest at the registered callback. Reauthorize local access
before the panel resumes the pending callback. The library consumes the pending
OAuth request and removes the callback query from the current history entry.
A full reload also clears memory-only schedule and credential state.

New Dropbox backups use the library's gzip-before-encryption format (ARDS v3).
New passwords require 16–128 characters and pass the library's weak-password
check. Historically used passwords can still open their respective files.
CardNest sets no application-specific stored or decoded backup size limit.
The published Angular library (22.1.0) still enforces its 64 MiB ceiling for
both sizes. This is not unlimited backup support. Larger datasets require
upstream large-file support; manual `.cnbak` backups remain available.
The browser writes append-only backups.

### Synthetic validation

The library encoded a portable snapshot with 10,000 synthetic transactions,
12 cards, categories, wallets, parking records and reminder preferences.
The raw and decoded snapshots were each 3,395,331 bytes. The uncompressed
encrypted file was 3,395,388 bytes and the compressed encrypted file was
118,145 bytes, a 28.7:1 ratio and a 96.5% reduction. The test compared the
decoded JSON byte for byte and checked the logical fingerprint. Real datasets
with more varied text or embedded material can compress less.

Receipt fixtures use two synthetic JPEGs, a 900 × 1,450 scan-style image
(266,818 bytes) and a 1,600 × 2,100 photo-style image (722,938 bytes).
Three copies of the pair, embedded as data URLs in transaction payloads,
produced 3,959,453 raw and decoded bytes and 2,920,463 stored encrypted
bytes, a 26.2% reduction. The decoded JSON matched byte for byte. Ten pairs
produced a 13,197,976-byte snapshot and hit the former 8 MiB stored limit.
Twenty-six pairs produced a 34,314,616-byte snapshot and hit the former
32 MiB decoded limit. Both were previously rejected before upload. These
are measurements of this fixture, not a fixed receipt count limit. The
application-specific limits have been removed; the regression test now
requires the larger fixture to upload and round-trip under the library's
unchanged default limits.

Starting initialization, a manual restore or full data deletion invalidates
the previous dataset authorization, even if the operation fails. Overlapping
operations keep Dropbox access closed until all have finished. A saved PIN
change or removal invalidates existing authorization and any PIN check that
started with the old credential. Test-data acknowledgement resets on dataset
changes and remains separate from PIN verification.

### Production dependency audit

`npm audit --omit=dev` reports eight affected packages with the current
lockfile (one critical, two high and five moderate). The Capacitor Android
8.4.1 WebView advisory applies to the shipped Android dependency and is the
highest priority for a separate update. The Angular compiler/core host
binding advisory affects installed browser runtime packages. The Angular
HTTP transfer cache and router SSR findings concern server-rendering
features that CardNest does not configure. Zod 4.4.2 is present through
Angular Forms. The audit identifies a collection validation issue, but no
CardNest path that validates untrusted collections through Zod was identified
in this review. This pass preserves the locked dependencies.

- [Capacitor Android advisory](https://github.com/advisories/GHSA-rvm3-566m-v7fv)
- [Angular host-binding advisory](https://github.com/advisories/GHSA-hh8m-fm6v-7cvg)
- [Angular transfer cache advisory](https://github.com/advisories/GHSA-p297-fm68-3q8c)
- [Zod advisory](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5)

Chrome tests at 1440 px and 360 px used an isolated profile and synthetic
Dropbox responses. They exercised callback consumption and cancellation,
password setup and reuse, password rotation and historical retry, backup
history and read-only preview, schedule changes, navigation, PIN checks
and the app lock's visibility event. The consent checkbox measured 20 px.
The updated screens were captured in both viewports. The consent panel passed
the scoped axe checks. The published panel's weekly weekday buttons still
trigger axe's `label-content-name-mismatch` rule because their visible short
day names differ from their full accessible labels. This needs review in
the library's next release.

The hardening pass ran the complete Angular suite on Linux under WSL2.
All 1,255 tests passed across 78 files. The 70 SMS fixtures, 15 environment
injection checks, lint, TypeScript checks and web isolation scan also passed.
The production web, hosted test and Android frontend builds completed on
Linux. All 10 Android isolation checks passed against the Linux-built assets.
The native debug APK built successfully using the existing Gradle
configuration, and the native JUnit report contains 182 passing tests.
Build warnings remain for the initial bundle and Cards stylesheet budgets.

The existing queued SQLite read transaction supplies a deterministic portable
snapshot and logical fingerprint. The adapter checks schema and the complete
table list during preview. Replace and merge are disabled and the adapter
rejects restore writes. Manual `.cnbak` recovery remains available.

The GitHub Pages workflow builds `production,dropbox-test` with the isolated
namespace and directory. The copied 404 page boots Angular at the registered
callback path. Live provider verification still requires an authorized test
registration and a browser profile containing only synthetic data. A regular
production build keeps Dropbox disabled.

## Native follow-up

The current Android app remains at API 24. The Maven facade
`io.github.actionanand.ar:dropbox-sync:1.4.1` requires API 26, so the Capacitor
allowlist excludes its plugin. The intended native retention target is two
backups. An Android rollout requires a separate API compatibility decision,
native host and callback registration, authorization-aware scheduling, and
SQLite restore with a revision check and write in the same transaction. Validate
actual provider recovery before enabling native or production cloud backup.
