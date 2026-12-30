import { copyFileSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { registerHooks } from 'node:module';

const main = 'android/app/src/main';
const isolated = process.env.CARDNEST_BACKUP_VALIDATION === '1';
const application = 'com.actionanand.cardnest.app';
const { appId, appName, plugins } = JSON.parse(
  readFileSync(main + '/assets/capacitor.config.json'),
);
const backup = plugins.CardNestBackupHost;
const { versionName, versionCode } = JSON.parse(readFileSync('android-version.json'));
if (
  appId !== application + (isolated ? '.backupvalidation' : '') ||
  !/^\d+\.\d+\.\d+$/.test(versionName) ||
  !Number.isInteger(versionCode) ||
  versionCode < 1 ||
  !backup?.namespace
) {
  throw new Error('Invalid CardNest Android backup configuration.');
}
const key = backup.enabled ? backup.appKey : '';
if (
  (key && !/^[a-z0-9]{15}$/.test(key)) ||
  (isolated && (key || backup.namespace !== 'cardnest-test'))
) {
  throw new Error('Invalid or unsafe Dropbox configuration.');
}

function patch(path, update) {
  const previous = readFileSync(path, 'utf8');
  const next = update(previous);
  if (next !== previous) writeFileSync(path, next);
}

for (const file of readdirSync('native/android/backup').filter((name) => name.endsWith('.kt'))) {
  copyFileSync(
    'native/android/backup/' + file,
    main + '/java/com/actionanand/cardnest/app/' + file,
  );
}
patch('android/variables.gradle', (source) =>
  source.replace(/\bminSdkVersion\s*=\s*\d+/, 'minSdkVersion = 26'),
);
patch('android/build.gradle', (source) =>
  source.includes('org.jetbrains.kotlin:kotlin-gradle-plugin:2.4.20')
    ? source
    : source.replace(
        /(classpath ['"]com\.android\.tools\.build:gradle:[^'"]+['"])/,
        "$1\n        classpath 'org.jetbrains.kotlin:kotlin-gradle-plugin:2.4.20'",
      ),
);
patch('android/app/build.gradle', (source) => {
  source = source
    .replace(/\bapplicationId\s+["'][^"']+["']/, 'applicationId "' + appId + '"')
    .replace(/\bversionName\s+["'][^"']+["']/, 'versionName "' + versionName + '"')
    .replace(/^ *manifestPlaceholders \+= \[dropboxCallbackScheme: '[^']+'\]\n/gm, '')
    .replace(
      /(defaultConfig\s*\{)/,
      "$1\n        manifestPlaceholders += [dropboxCallbackScheme: 'db-" +
        (key || 'cardnest-disabled') +
        "']",
    );
  if (isolated) {
    source = source.replace(/\bversionCode\s+\d+/, 'versionCode ' + versionCode);
  }
  if (!source.includes('net.zetetic:sqlcipher-android:4.10.0@aar')) {
    source = source.replace(
      /(dependencies\s*\{)/,
      "$1\n    compileOnly 'net.zetetic:sqlcipher-android:4.10.0@aar'\n    compileOnly 'androidx.sqlite:sqlite:2.4.0'",
    );
  }
  if (
    isolated &&
    !source.includes("androidTestCompileOnly 'net.zetetic:sqlcipher-android:4.10.0@aar'")
  ) {
    source = source.replace(
      /(dependencies\s*\{)/,
      "$1\n    androidTestCompileOnly 'net.zetetic:sqlcipher-android:4.10.0@aar'\n    androidTestCompileOnly 'androidx.sqlite:sqlite:2.4.0'",
    );
  }
  return source;
});
patch(main + '/AndroidManifest.xml', (source) => {
  const host = application + '.CardNestBackupApplication';
  if (!source.includes('android:name="' + host + '"')) {
    source = source.replace(/<application\b/, '<application android:name="' + host + '"');
  }
  return isolated
    ? source.replace(
        /\s*<uses-permission\s+android:name="android\.permission\.(?:READ_SMS|RECEIVE_SMS)"\s*\/>/g,
        '',
      )
    : source;
});
patch(main + '/res/values/strings.xml', (source) =>
  source.replace(/(<string name="(?:app_name|title_activity_main)">)[^<]+/g, '$1' + appName),
);

// Use one table allowlist and device credential list in the WebView and native adapters.
const {
  BACKUP_TABLES,
  DEVICE_BACKUP_PREFERENCES,
  BACKUP_DATASET_EPOCH,
  BACKUP_FORMAT,
  BACKUP_FORMAT_VERSION,
  BACKUP_RECEIPT_HEADER,
  BACKUP_ROW_CHAR_LIMIT,
  CLASSIFY_BACKUP_WALLET,
  LOCAL_BACKUP_PREFERENCE_PREFIX,
  LOCAL_BACKUP_PREFERENCE_SQL,
  LOCAL_BACKUP_TABLES,
  PROTECTED_CARD_RESTORE_NOTICE,
  RECONCILE_SPLIT_GROUPS,
} = await import('../src/app/core/data/backup-schema.ts');
const { STAGE_LOCAL_SMS_BINDINGS, RECONCILE_LOCAL_SMS_BINDINGS } =
  await import('../src/app/core/data/backup-local-sms.ts');
const migrationImports = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === './bank-activity-latest' && context.parentURL?.endsWith('/migrations.ts')) {
      return nextResolve(specifier + '.ts', context);
    }
    return nextResolve(specifier, context);
  },
});
const { DATABASE_MIGRATIONS, PARKING_RETENTION_SQL, CLASSIFY_LEGACY_ADJUSTMENTS } =
  await import('../src/app/core/data/migrations.ts');
migrationImports.deregister();
const { INITIAL_DATA_KEY } = await import('../src/app/core/data/app-initialization.ts');
const { RECONCILE_BANK_ACTIVITY_LATEST } =
  await import('../src/app/core/data/bank-activity-latest.ts');
const { CATEGORY_CATALOG_SQL, CATEGORY_CONFLICT_STRATEGY } =
  await import('../src/app/core/data/category-catalog-sql.ts');
const categories = readFileSync('src/app/core/data/default-categories.json', 'utf8');
const kotlinString = (value) => JSON.stringify(value).replaceAll('$', '\\$');
const kotlinList = (entries) => [...entries].map(kotlinString).join(', ');
writeFileSync(
  main + '/java/com/actionanand/cardnest/app/CardNestBackupSchema.kt',
  [
    'package com.actionanand.cardnest.app',
    '// Generated from the CardNest SQLite schema and backup allowlist.',
    'internal object CardNestBackupSchema {',
    '    const val version = ' + DATABASE_MIGRATIONS.at(-1).version,
    '    const val format = ' + kotlinString(BACKUP_FORMAT),
    '    const val formatVersion = ' + BACKUP_FORMAT_VERSION,
    '    const val rowCharLimit = ' + BACKUP_ROW_CHAR_LIMIT,
    '    const val receiptHeader = ' + kotlinString(BACKUP_RECEIPT_HEADER),
    '    const val classifyWallet = ' + kotlinString(CLASSIFY_BACKUP_WALLET),
    '    const val localPreferencePrefix = ' + kotlinString(LOCAL_BACKUP_PREFERENCE_PREFIX),
    '    const val localPreferenceSql = ' + kotlinString(LOCAL_BACKUP_PREFERENCE_SQL),
    '    const val datasetEpoch = ' + kotlinString(BACKUP_DATASET_EPOCH),
    '    const val categories = ' + kotlinString(JSON.stringify(JSON.parse(categories))),
    '    const val categoryConflictStrategy = ' + kotlinString(CATEGORY_CONFLICT_STRATEGY),
    '    object CategorySql {',
    ...Object.entries(CATEGORY_CATALOG_SQL).map(
      ([name, sql]) => '        const val ' + name + ' = ' + kotlinString(sql),
    ),
    '    }',
    '    val localBackupTables = setOf(' + kotlinList(LOCAL_BACKUP_TABLES) + ')',
    '    const val protectedCardReview = ' + kotlinString(PROTECTED_CARD_RESTORE_NOTICE),
    '    val stageSmsBindings = listOf(' + kotlinList(STAGE_LOCAL_SMS_BINDINGS) + ')',
    '    val reconcileSmsBindings = listOf(' + kotlinList(RECONCILE_LOCAL_SMS_BINDINGS) + ')',
    '    val tables = listOf(' + kotlinList(BACKUP_TABLES) + ')',
    '    val devicePreferences = setOf(' + kotlinList(DEVICE_BACKUP_PREFERENCES) + ')',
    '    const val markRestored = ' +
      kotlinString(
        "INSERT OR REPLACE INTO app_preferences(key, encrypted_value) VALUES ('" +
          INITIAL_DATA_KEY +
          "','RESTORED')",
      ),
    '    const val parkingRetention = ' + kotlinString(PARKING_RETENTION_SQL),
    '    val reconcileAfterRestore = listOf(' +
      kotlinList([
        ...RECONCILE_BANK_ACTIVITY_LATEST,
        CLASSIFY_LEGACY_ADJUSTMENTS,
        ...RECONCILE_SPLIT_GROUPS,
      ]) +
      ')',
    '}',
    '',
  ].join('\n'),
);

if (isolated) {
  const androidTest = 'android/app/src/androidTest';
  const tests = androidTest + '/java/com/actionanand/cardnest/app';
  mkdirSync(tests, { recursive: true });
  mkdirSync(androidTest + '/assets', { recursive: true });
  for (const file of readdirSync('native/android/backup/testing')) {
    copyFileSync('native/android/backup/testing/' + file, tests + '/' + file);
  }
  writeFileSync(
    androidTest + '/assets/cardnest-test-migrations.json',
    JSON.stringify(
      DATABASE_MIGRATIONS.flatMap((migration) => [
        ...migration.statements,
        'PRAGMA user_version = ' + migration.version,
      ]),
    ),
  );
}
