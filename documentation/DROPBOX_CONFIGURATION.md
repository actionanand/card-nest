# CardNest Dropbox configuration

The browser pilot includes the published Dropbox dependency, OAuth callback route and read-only SQLite restore preview. Native registration and actual restore remain pending. Production cloud backup remains disabled. No existing manual .cnbak backup code has changed.

## Registration

Create a scoped Dropbox app with App Folder access named CardNest, and grant account_info.read, files.metadata.read, files.content.read and files.content.write. Register exactly:

- https://actionanand.github.io/card-nest/dropbox/callback
- http://localhost:3028/dropbox/callback

The browser uses OAuth PKCE. The native Android SDK will use db-<app key> instead. The browser pilot implements the callback route and uses the Pages 404 entry point to preserve the authorization query.

The actual authorized Dropbox root is determined by the registration, not by the environment name. The API paths are relative to that root. CARDNEST_APP_NAME is the common display name, Capacitor app name and backup filename prefix. Namespaces and directories are stable identities, not dynamically derived from a display name.

## Settings

| Setting | Production | Development |
| --- | --- | --- |
| Namespace | cardnest | cardnest-test |
| Managed directory | /cardnest-managed-backups | /cardnest-managed-test-backups |
| Enabled | false pending approval | only with a valid supplied key |
| Extension | bkcn | bkcn |
| Retention target | 2 | 2 |
| Scope | managed-directory | managed-directory |
| Configured maximum size | none | none |
| Password protection | required | required |
| Schedule | manual | manual |

This is the intended native retention policy. The Angular browser transport in 22.0.0 does not support pruning, so the browser adapter omits retentionCount and managed-directory scope from the runtime DropboxSyncConfig. The library's technical capacity bounds still apply. Remote deletion at the App Folder root is not enabled.

## Environment placeholders

Each concrete environment contains a visible `appKey: 'DROPBOX_APP_KEY_PLACEHOLDER'`
inside `dropboxSync: createDropboxEnvironment({ ... })`. This follows Ping Metric's
`PASSWORD_HASH_PLACEHOLDER` approach: edit the value directly for local use, and
let an explicit CI step replace the placeholder before a hosted build.

| File | Used by | How the key is supplied |
| --- | --- | --- |
| `src/environments/environment.development.ts` | `npm run develop`, default `ng serve`, development builds | Replace `DROPBOX_APP_KEY_PLACEHOLDER` locally |
| `src/environments/environment.production.ts` | Normal production and Android builds | CI replacement from `DROPBOX_APP_KEY`, or an explicit local edit |
| `src/environments/environment.dropbox-test.ts` | Explicit hosted test build (`production,dropbox-test`) | CI replacement from `DROPBOX_APP_KEY`, or an explicit local edit |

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

## Next stage

The published Angular package and compatible Lucide peer are installed. Remaining
work includes native host registration and callback handling, the API 26 minimum,
durable SQLite revision/restore guards, and actual OAuth and backup/restore
validation using test data. Keep test and production directories separate even
for test APKs (an Android test build needs an explicit test environment selection).
Existing manual backup/restore stays on .cnbak until a separate backward-compatible
migration to the common .bkcn format.


## Browser integration pilot

The installed npm dependency is now pinned to 22.0.0 with the compatible Lucide peer.
Settings > Backup & data > Dropbox Sync (test) opens the actual library panel.
The local development and explicit hosted Pages test builds enable it only for the
test namespace/directory. A normal production build stays disabled. The Pages
workflow explicitly runs `npm run build:gh -- --configuration=production,dropbox-test` (the npm argument separator is required). It fails before deployment if the repository key is missing/invalid or the generated browser JavaScript does not contain the key and test directory. The hosted pilot allows authorized testing
on the registered HTTPS callback. The existing copied 404.html boots the Angular
router at the exact callback path without altering its OAuth query; verify the
live callback in Dropbox. Do not use actual financial data.

Confirm that the browser profile contains synthetic records and verify the app
PIN (if configured) before opening the panel. Browser tokens live in service
memory. OAuth redirects reload the app; reauthorize the local test gate on
return. Leaving the page discards the service session. Lock/background cancels
the operation, stops foreground scheduling, and hides the panel.

The adapter exports a consistent portable SQLite snapshot through the existing
write queue and read transaction, with deterministic row order, a session-local
mutation counter and SHA-256 fingerprint. It delegates encryption and remote
verification to the library. Download/decrypt preview checks the current schema
and complete table list but never replaces or merges the database. This is a
backup test, not a validated recovery implementation. Do not treat a successful
preview as proof of a transactional restore. The existing manual .cnbak backup
remains the supported recovery method. Browser pruning is intentionally omitted
from the runtime config. No size override is passed; the library's technical
capacity limit remains.

The native plugin is excluded using Capacitor's Android plugin allowlist until
API 26 support, native host registration, durable revision fencing, restore and
WorkManager validation are implemented. This preserves the existing Android
API 24 release and the other native integrations. No production native or cloud
data migration takes place here.
