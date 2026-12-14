# CardNest Dropbox configuration

This commit prepares build configuration only. The Dropbox npm dependency, runtime integration, OAuth callback route, SQLite adapter and native registration are still pending. Production cloud backup remains disabled. No existing manual .cnbak backup code has changed.

## Registration

Create a scoped Dropbox app with App Folder access named CardNest, and grant account_info.read, files.metadata.read, files.content.read and files.content.write. Register exactly:

- https://actionanand.github.io/card-nest/dropbox/callback
- http://localhost:3028/dropbox/callback

The browser uses OAuth PKCE. The native Android SDK will use db-<app key> instead. Implement the callback route and a static Pages entry point preserving the authorization query before enabling the browser feature.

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

Run npm run configure:dropbox before invoking ng directly if the key changes. Do not commit the generated file. The settings alone do not expose a Connect button or create backups.

## Next stage

Add the published Angular package and compatible Lucide peer, register the Android host at application startup with the same config and callback scheme, address the API 26 minimum, implement durable SQLite revision/restore guards, and validate actual OAuth and backup/restore using test data. Keep test and production directories separate even for test APKs (an Android test build needs an explicit test environment selection). Native Gradle/manifest registration is not implemented in this commit. Existing manual backup/restore stays on .cnbak until a separate backward-compatible migration to the common .bkcn format.
