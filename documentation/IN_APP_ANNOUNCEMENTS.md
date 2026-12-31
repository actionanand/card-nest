# In-app announcements

CardNest includes one reusable root-owned, informational announcement popup on web and Android. It uses the [AR App Announcements repository](https://github.com/actionanand/ar-app-announcements/tree/master) as its public, read-only data source; GitHub Pages and an additional server are not required. Changes to that repository change future eligible messages without an app update. This is an in-app message, not an Android push notification.

## Configuration

Edit `src/environments/announcements.config.ts`, included in production, development, and the public GitHub Pages build (the `github-pages` and `dropbox-test` environments inherit the production announcement configuration). Only the isolated Android backup-validation environment suppresses live announcements. Public Pages retains its existing hosted Dropbox configuration without the validation-only prompt. The separately selected `dropbox-test` configuration requires test-data consent; announcements are independent of Dropbox.

| Property                   | Default                                                                      | Meaning                                                                                               |
| -------------------------- | ---------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `enabled`                  | `true`                                                                       | Local build-time kill switch; false prevents network requests and automatic popups.                   |
| `apiBaseUrl`               | `https://raw.githubusercontent.com/actionanand/ar-app-announcements/master/` | Trusted HTTPS base, ending in a slash. App identity and endpoint are never read from remote data.     |
| `appId`                    | `card-nest`                                                                  | Folder name in the announcement repository.                                                           |
| `language`                 | `en`                                                                         | CardNest is currently English-only; locale maps are resolved by exact tag, parent tags, then English. |
| `includeShared`            | `true`                                                                       | Also fetch broadcast announcements.                                                                   |
| `requestTimeoutMs`         | `10000`                                                                      | Bounded request and body-read deadline, capped at ten seconds per feed.                               |
| `minimumRefreshIntervalMs` | `60000`                                                                      | Minimum time between foreground attempts per feed, at least 60 seconds.                               |
| `maxCacheAgeDays`          | `7`                                                                          | Last-valid-feed fallback, maximum seven days.                                                         |

The app reads these two URLs independently:

- [CardNest](https://raw.githubusercontent.com/actionanand/ar-app-announcements/master/card-nest/announcements.json)
- [Shared broadcast](https://raw.githubusercontent.com/actionanand/ar-app-announcements/master/shared/announcements.json)

Edit the first for a CardNest-only announcement. Edit the second for a broadcast (for example a New Year greeting) to all **compatible, opted-in** apps. Never add an app-specific version code restriction to a shared greeting. No changes to CardNest are required for each message. Other applications must integrate a compatible schema-2 client first. Existing LocalTell consumers of its old endpoint are unaffected.

## Publish a message

Refer to the [complete announcement property reference](https://github.com/actionanand/ar-app-announcements/blob/master/documentation/ANNOUNCEMENT-REFERENCE.md) and [schema](https://github.com/actionanand/ar-app-announcements/blob/master/schemas/announcements.schema.json). Use a unique ID, initial revision 1, enabled true, and English text. Localized Tamil (`ta`), Sanskrit (`sa`) and further languages are allowed by the common schema. For a temporary message use explicit publication and expiration instants. India time can be written directly, e.g. `2027-01-01T00:00:00+05:30`. Dates are independent of CardNest's format setting.

| Repeat policy       | CardNest behavior                                                                 |
| ------------------- | --------------------------------------------------------------------------------- |
| `once`              | Once per revision after the first actual presentation.                            |
| `every_launch`      | At most once per new root session; default.                                       |
| `first_n_launches`  | At most `maxDisplays` actual presentations in different launches.                 |
| `until_dismissed`   | Once per new launch until explicitly acknowledged with OK.                        |
| `once_per_revision` | Compatibility alias of `until_dismissed`.                                         |
| `cooldown`          | At most once per launch, after `cooldownSeconds` elapsed; optional `maxDisplays`. |

The current backup migration notice requests three visible launches and targets CardNest 1.3.0 or later. It instructs users to create a new encrypted `.bkcn` backup and retain older backups until verification. Actual activation is controlled by the hosted feed. To stop a notice, disable it or remove it from a valid feed. Increment its revision deliberately to reset local repeat state; editing text alone preserves the counts. Time-sensitive messages should have an expiry because offline installations can use cached data.

## Host behavior and boundaries

- Highest eligible priority wins across both independently validated feeds; app-specific wins ties and duplicate IDs; then newest publication and stable ID order. At most one automatic dialog per new root (including a new browser document), not per route, rotation, unlock or resume. A fetch alone never counts.
- CardNest intentionally renders every supported display style as the same read-only popup. OK is the sole visible action; remote labels, links, routes and store actions are not executed. OK temporarily closes ordinary notices and permanently acknowledges an explicit dismissal policy; the dialog explains permanent acknowledgement. Android Back or Escape closes for the current launch only.
- The app only presents on the normal dashboard, when foreground, unlocked, initialized, and idle, without interfering with navigation, other dialogs, permission requests, transaction drafts, loading, backup/restore or write recovery. It closes rather than exposing an announcement above a lock or another workflow.
- Uses native modal dialog, CardNest theme tokens, focus trapping, scroll lock, and accessible title/description. If proper modal rendering is unavailable it suppresses the notice.
- Requests contain no authentication, device identifiers added by CardNest, user data, tracking or acknowledgement uploads. Normal network metadata remains visible to the public HTTPS service. HTML-like strings render as text. Both feeds are capped at 64 KiB and validated before use; malformed or stale feeds and unreachable networks do not block the app. Redirects are rejected.
- Local storage holds independent endpoint-scoped caches and installation/app-scoped revision/display history, not SQLite ledger rows or portable backups. Where available, Web Locks serializes history changes across browser tabs. Clearing app data or local storage resets history. A corrupted/inaccessible history suppresses presentation rather than risking repeated bounded messages.
- The client refreshes on launch and foreground return, throttled as configured. It checks cached scheduling boundaries while foreground; it does not continuously poll, run background jobs, or provide guaranteed instant delivery.

## Implementation and reuse

`src/app/shared/announcements/announcement-model.ts` is the framework-independent schema/merge/repeat contract; `announcement-client.ts` handles fetch/cache/history; `announcement-popup.ts` is the reusable Angular standalone root renderer. The app shell supplies eligibility and foreground signals and the environment supplies identity, source, language and feature flag. Reuse this separation in additional Angular/Capacitor apps; adapt the host's version, theme, authorization and safe presentation gates rather than copying the data/selection rules into pages. This is currently an internal CardNest module, not a newly published npm library.

## Validation and release checklist

Run in WSL2 with the repository's supported Linux Node/npm:

```sh
npm ci
npm test -- --watch=false --include 'src/app/shared/announcements/*.spec.ts'
npm test -- --watch=false --include src/app/app.spec.ts --include src/app/features/settings/settings.spec.ts
npm run lint
npm run build -- --configuration production
npm run build:gh -- --configuration=production,github-pages
npm run test:web-isolation
npm run build:android
```

For Pages, verify the actual `production,github-pages` build under `/card-nest/` in a fresh browser session. Both raw GitHub feed requests must succeed and an eligible notice must render on the dashboard. Verify the full-page loader spins even when the device requests reduced motion; decorative motion elsewhere still follows that preference.

Inspect the **Android SMS Test APK** feature-branch workflow. Its APK is isolated from the production app. Before releasing to Play Store, install the debug APK and test: initial launch and repeat count across three fresh launches, no fourth, recent-app switching/rotation, lock with PIN and biometrics, delayed/offline/malformed feeds, dark theme, Android Back, overlapping permission and loading dialogs, no duplicate/obscuring popup during SMS and backup flows, proper dashboard fallback after deep links. Use synthetic messages or an isolated local fixture to test shared precedence and expiry; do not publish test messages to the live feed. Test a production-signed in-place update separately. No version bump, dependency upgrade, merge, deployment, or Play Store publishing is part of this implementation.
