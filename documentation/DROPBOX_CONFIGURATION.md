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

This is the intended native retention policy. The Angular browser transport in 22.0.0 does not support pruning: when implementing the browser adapter, omit retentionCount and managed-directory scope from the runtime DropboxSyncConfig. Keep the existing technical capacity bounds; omitting a custom size limit does not remove those bounds. Do not enable remote deletion at the App Folder root.

## Build-time key

The existing repository Actions secret DROPBOX_APP_KEY is passed into the Pages Angular build and Android build workflow. The npm configure:dropbox script writes an ignored TypeScript file using that environment variable. Normal install/build/test/serve scripts regenerate it; an absent key generates an empty string. A malformed nonempty value fails early. Never put a Dropbox App Secret, token or backup password in build variables or application assets. The public app key is not a confidential credential in distributed clients.

Local development from WSL2:

```bash
cd /mnt/c/AR_Files/code/card-nest
git fetch origin --prune
git switch feature/dropbox-sync
git pull --ff-only origin feature/dropbox-sync
npm ci
read -rs -p 'Dropbox App Key: ' DROPBOX_APP_KEY; echo
export DROPBOX_APP_KEY
npm run develop
```

For repeated local development, create the ignored repository-root file `.env.dropbox.local` containing exactly `DROPBOX_APP_KEY=YOUR_PUBLIC_APP_KEY` (replace the placeholder with the real app key). Then `npm run develop`, `npm start` and `npm run watch` automatically read it at startup. A nonempty exported environment variable takes precedence; an empty value falls back to the local file. Startup prints the selected source (never the key). A local file with a missing key or malformed key fails early instead of silently disabling the pilot. Other builds, tests and CI do not read this file; they continue to use only the environment variable. Restart the server after changing the file. If the browser still says not configured, check the startup message and run the generator with the local flag to verify the source. Other npm commands may regenerate the shared file without the local key; restart the dev server after running such commands. Do not commit the local file or generated TypeScript file. Never store an app secret, access token or backup password in this file.

For a direct local Angular CLI invocation, run `npm run configure:dropbox -- --local` first, then use `npx ng serve --port 3028`. Open `http://localhost:3028/dropbox` using the exact registered origin. `npm start` defaults to port 4200; use port 3028 or separately register/configure the matching redirect URI.

## Next stage

Add the published Angular package and compatible Lucide peer, register the Android host at application startup with the same config and callback scheme, address the API 26 minimum, implement durable SQLite revision/restore guards, and validate actual OAuth and backup/restore using test data. Keep test and production directories separate even for test APKs (an Android test build needs an explicit test environment selection). Native Gradle/manifest registration is not implemented in this commit. Existing manual backup/restore stays on .cnbak until a separate backward-compatible migration to the common .bkcn format.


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
