# CardNest

This project was generated using [Angular CLI](https://github.com/angular/angular-cli) version 22.0.4.

## Development server

To start a local development server, run:

```bash
npm run develop
```

Once the server is running, open your browser and navigate to `http://localhost:3026/`. The application will automatically reload whenever you modify any of the source files.

## Live URL

1. https://actionanand.github.io/card-nest/

## Android release versioning

Every push to `main-android` runs the
[Android release workflow](.github/workflows/android-build.yml), which increments
`versionCode` exactly once with the [version script](scripts/bump-android-version.js)
before building the APK and AAB. This applies to merges, fast-forwards and direct
commits, whatever files they change. `versionName` stays `1.1.9`; the next release
uses `1.1.9 (49)`, provided 49 is not already used in Google Play (the workflow
cannot query Play). Never reuse a code or rename an older AAB.

Feature debug builds, `main`, `main-github`, manual dispatches and tags never
increment the version. Manual and tag builds use the checked-in version.

After a signed build and APK/AAB version verification, the workflow commits
[version metadata](android-version.json), [app version](src/app/core/app-version.ts)
and release artifacts together with `[skip ci]`. The commit is skipped by Actions
and is pushed with the workflow token, so it cannot start another release build.
Runs are serialized per branch. If `main-android` advanced during the build, the
workflow fails instead of publishing stale binaries, and it never rebases or
force-pushes.

The [release safety checks](.github/workflows/android-release-checks.yml) run
Node tests in GitHub Actions; the release build also inspects the APK with `aapt`
and the AAB with pinned `bundletool`.

## Architecture

```text
src/app/
  core/
    data/       SQLite gateway and ordered migrations
    models/     Strict domain contracts
    services/   Pure money, billing-cycle, EMI, and state logic
  features/     Lazy dashboard, cards, transactions, reminders, reports, settings
  shared/       Reusable presentation building blocks
```

## Parking Memo

Open **Parking Memo** from the navigation menu. It remains available when Indian
Utilities is disabled and works offline on Web and Android without GPS, new
permissions, external services, or a separate financial ledger.

- Register two-wheelers, four-wheelers, buses, trucks or cycles. Owner/User name and
  type are required; international registration numbers are optional. Edit manual
  vehicle metadata in the profile popup.
- Existing FASTag vehicles are discovered by stable payment-source ID. Complete
  missing owner/type metadata before parking. Registration and availability remain
  controlled from Wallets. Confirm linking a matching manual profile to preserve its
  metadata and parking history.
- Self vehicles stay active indefinitely. Relative's and Rented vehicles default to
  a one-week policy, with 1/3/7/14/30-day and Keep active options. Unrelated edits
  preserve deadlines. Expired policies defer until parking closes. Manual
  archive/reactivate/delete actions require confirmation; FASTag profiles are exempt.
- Park with a place, optional free-text location/note and local start date/time.
  Edit active parking or close it through a timestamp confirmation. Only one active
  session per vehicle is allowed; closing never creates an expense.
- Search and filter history, including archived/deleted vehicles. The latest 100
  completed records are retained globally by closing time and stable ID. Configure
  `parkingHistoryLimit` in the build environments.
- Assign an existing card/bank/cash/FASTag/wallet purchase within the parking period
  plus one local calendar day at each end, or finalize Free parking. Charges lock
  after acknowledgement. Linked details reflect transaction edits; deleted financial
  references allow replacement. Parking actions never change balances or transactions.

Migration **21** adds `parking_vehicles` and `parking_sessions`. Portable/encrypted
backups include metadata, deadlines, snapshots, active sessions, archived vehicles,
history and charge references. Older backups without parking tables remain valid.
See [database schema](documentation/DATABASE_SCHEMA.md) and
[console reference](documentation/CARD_NEST_DATABASE_CONSOLE_REFERENCE.md).

## Cloning Guide

1.  Clone only the remote primary HEAD (default: origin/main)

```bash
git clone <url> --single-branch
```

2. Only specific branch

```bash
git clone <url> --branch <branch> --single-branch [<folder>]
```

```bash
git clone <url> --branch <branch>
```

3. Cloning repositories using degit
   - main branch is default.

```bash
npx degit github:user/repo#branch-name <folder-name>
```

4. Cloning repositories using **gitpick**

```bash
npx gitpick github_proj_url -b branch-name
```

5. Cloning this project with skeleton

```bash
git clone https://github.com/actionanand/card-nest.git --branch 1-skeleton new-proj-name
```

```bash
npx degit github:actionanand/card-nest#1-skeleton new-proj-name
```

```bash
npx gitpick https://github.com/actionanand/card-nest -b 1-skeleton
```

## Automate using `Prettier`, `Es Lint` and `Husky`

1. Install the compatible node version

```bash
  nvm install v24.16.0
```

2. Install and Configure Prettier
   - Install prettier as below:

   ```bash
     npm install prettier -D
   ```

   - Create a `.prettierrc.yml` file and write down the format as below: - [online ref](https://prettier.io/docs/en/options.html)

   ```yml
   trailingComma: 'all'
   tabWidth: 2
   useTabs: false
   semi: true
   singleQuote: true
   bracketSpacing: true
   bracketSameLine: true
   arrowParens: 'avoid'
   printWidth: 120
   overrides:
     - files:
         - '*.js'
         - '*.jsx'
       options:
         bracketSpacing: true
         jsxSingleQuote: true
         semi: true
         singleQuote: true
         tabWidth: 2
         useTabs: false
     - files:
         - '*.ts'
       options:
         tabWidth: 2
   ```

   - Create a `.prettierignore` file and write as below(sample)

   ```gitignore
   # Ignore artifacts:
   build
   coverage
   e2e
   node_modules
   dist
   dest
   reports

   # Ignore files
   *.lock
   package-lock.json
   yarn.lock
   ```

3. Install `Es Lint`, if not installed

```bash
ng add @angular-eslint/schematics
```

if error comes, use the below command

```shell
ng add @angular-eslint/schematics@22.1.0
# or
ng add @angular-eslint/schematics@next
```

4. Configure pre-commit hooks

Pre-commit hooks are a nice way to run certain checks to ensure clean code. This can be used to format staged files if for some reason they weren’t automatically formatted during editing. [husky](https://github.com/typicode/husky) can be used to easily configure git hooks to prevent bad commits. We will use this along with [pretty-quick](https://github.com/azz/pretty-quick) to run Prettier on our changed files. Install these packages, along with [npm-run-all](https://github.com/mysticatea/npm-run-all), which will make it easier for us to run npm scripts:

```bash
npm install -D husky pretty-quick npm-run-all
```

To configure the pre-commit hook, simply add a `precommit` npm script. We want to first run Prettier, then run TSLint on the formatted files. To make our scripts cleaner, I am using the npm-run-all package, which gives you two commands, `run-s` to run scripts in sequence, and `run-p` to run scripts in parallel:

```json
  "precommit": "run-s format:fix lint",
  "format:fix": "pretty-quick --staged",
  "format:check": "prettier --config ./.prettierrc --list-different \"src/{app,environments,assets}/**/*{.ts,.js,.json,.css,.scss}\"",
  "format:all": "prettier --config ./.prettierrc --write \"src/{app,environments,assets}/**/*{.ts,.js,.json,.css,.scss}\"",
  "lint": "ng lint",
```

5. Initialize husky
   - Run it once

   ```bash
     npx husky init
   ```

   - Add a hook

   ```bash
     echo "npm run precommit" > .husky/pre-commit
   ```

   - Make a commit

   ```bash
     git commit -m "Keep calm and commit"
     # `npm run precommit and npm test` will run every time you commit
   ```

6. How to skip prettier format only in particular file
   1. JS

   ```js
   matrix(1, 0, 0, 0, 1, 0, 0, 0, 1);

   // prettier-ignore
   matrix(
       1, 0, 0,
       0, 1, 0,
       0, 0, 1
     )
   ```

   2. JSX

   ```jsx
   <div>
     {/* prettier-ignore */}
     <span     ugly  format=''   />
   </div>
   ```

   3. HTML

   ```html
   <!-- prettier-ignore -->
   <div         class="x"       >hello world</div            >

   <!-- prettier-ignore-attribute -->
   <div
     (mousedown)="       onStart    (    )         "
     (mouseup)="         onEnd      (    )         "
   ></div>

   <!-- prettier-ignore-attribute (mouseup) -->
   <div (mousedown)="onStart()" (mouseup)="         onEnd      (    )         "></div>
   ```

   4. CSS

   ```css
   /* prettier-ignore */
   .my    ugly rule
     {
   
     }
   ```

   5. Markdown

   ```md
     <!-- prettier-ignore -->

   Do not format this
   ```

   6. YAML

   ```yml
   # prettier-ignore
   key  : value
     hello: world
   ```

   7. For more, please [check](https://prettier.io/docs/en/ignore.html)

## Generate environment files

```bash
ng generate environments
```

## Code scaffolding

Angular CLI includes powerful code scaffolding tools. To generate a new component, run:

```bash
ng generate component component-name
```

For a complete list of available schematics (such as `components`, `directives`, or `pipes`), run:

```bash
ng generate --help
```

## Building

To build the project run:

```bash
ng build
```

This will compile your project and store the build artifacts in the `dist/` directory. By default, the production build optimizes your application for performance and speed.

## Running unit tests

To execute unit tests with the [Vitest](https://vitest.dev/) test runner, use the following command:

```bash
ng test
```

## Running end-to-end tests

For end-to-end (e2e) testing, run:

```bash
ng e2e
```

Angular CLI does not come with an end-to-end testing framework by default. You can choose one that suits your needs.

## Additional Resources

For more information on using the Angular CLI, including detailed command references, visit the [Angular CLI Overview and Command Reference](https://angular.dev/tools/cli) page.

## Backup and restore

Open **Settings → Backup & data → Backup & Restore** on web and Android 8.0
or later. The published [Backup UI Suite 22.3.4](https://www.npmjs.com/package/@ng-ar/backup-ui/v/22.3.4)
creates encrypted, compressed `.bkcn` files for manual and Dropbox backups.
Historical `.cnbak` files are unsupported. On Android, the published bridges
use Maven Central 1.6.2. Backup replacement retains local SMS evidence and
discovery progress and warns before clearing saved full card details. See the
[Backup & Restore configuration](documentation/DROPBOX_CONFIGURATION.md) and
[validation report](documentation/BACKUP_VALIDATION.md).

## In-app announcements

CardNest can display read-only app-specific and shared announcements from
[AR App Announcements](https://github.com/actionanand/ar-app-announcements).
The [configuration and integration guide](documentation/IN_APP_ANNOUNCEMENTS.md)
explains the local feature flag, remote schedule and repeat policies, safe
presentation, and validation procedure.
