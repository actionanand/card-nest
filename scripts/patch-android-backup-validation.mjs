import { copyFileSync, readFileSync, writeFileSync } from 'node:fs';

const isolated = process.env.CARDNEST_BACKUP_VALIDATION === '1';
const root = 'android/app/src/main';
const java = root + '/java/com/actionanand/cardnest/app';
const application = 'com.actionanand.cardnest.app';
const host = application + '.CardNestBackupApplication';

function patch(path, change) {
  const current = readFileSync(path, 'utf8');
  const updated = change(current);
  if (current !== updated) writeFileSync(path, updated);
}

if (isolated) {
  const { versionName } = JSON.parse(readFileSync('android-version.json', 'utf8'));
  if (!/^\d+\.\d+\.\d+$/.test(versionName)) throw new Error('Invalid Android versionName.');
  copyFileSync(
    'native/android/backup/CardNestBackupApplication.kt',
    java + '/CardNestBackupApplication.kt',
  );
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
    source = source.replace(
      /applicationId\s+["']com\.actionanand\.cardnest\.app["']/,
      'applicationId "' + application + '.backupvalidation"',
    );
    source = source.replace(/\bversionName\s+["'][^"']+["']/, 'versionName "' + versionName + '"');
    if (!source.includes('dropboxCallbackScheme')) {
      source = source.replace(
        /(defaultConfig\s*\{)/,
        "$1\n        manifestPlaceholders += [dropboxCallbackScheme: 'db-cardnest-disabled']",
      );
    }
    if (!source.includes('net.zetetic:sqlcipher-android:4.10.0@aar')) {
      source = source.replace(
        /(dependencies\s*\{)/,
        "$1\n    compileOnly 'net.zetetic:sqlcipher-android:4.10.0@aar'",
      );
    }
    if (!source.includes('androidx.sqlite:sqlite:2.4.0')) {
      source = source.replace(
        /(dependencies\s*\{)/,
        "$1\n    compileOnly 'androidx.sqlite:sqlite:2.4.0'",
      );
    }
    return source;
  });
  patch(root + '/AndroidManifest.xml', (source) =>
    source
      .replace(/<application(?! android:name=)/, '<application android:name="' + host + '"')
      .replace(
        /\s*<uses-permission\s+android:name="android\.permission\.(?:READ_SMS|RECEIVE_SMS)"\s*\/>/g,
        '',
      ),
  );
  patch(root + '/res/values/strings.xml', (source) =>
    source.replace(
      /(<string name="(?:app_name|title_activity_main)">)[^<]+/g,
      '$1CardNest Backup Validation',
    ),
  );
  patch(java + '/MainActivity.java', (source) => {
    const start = source.indexOf('    @JavascriptInterface\n    public void saveBackup(');
    const end = source.indexOf('\n  private void showLaunchOverlay', start);
    if (start < 0 || end < 0) throw new Error('The old backup bridge could not be located.');
    source =
      source.slice(0, start) +
      [
        '    @JavascriptInterface',
        '    public void revokeBackupAccess() {',
        '      ((CardNestBackupApplication) getApplication()).revoke(MainActivity.this);',
        '    }',
        '',
        '    @JavascriptInterface',
        '    public boolean hasBackupAccess() {',
        '      return ((CardNestBackupApplication) getApplication()).hasAccess(MainActivity.this);',
        '    }',
        '  }',
        '',
      ].join('\n') +
      source.slice(end);
    return source
      .replace(
        '    super.onCreate(savedInstanceState);',
        '    registerPlugin(CardNestBackupHostPlugin.class);\n    super.onCreate(savedInstanceState);',
      )
      .replace(
        /  @Override\n  protected void onActivityResult[\s\S]*?(?=  private void dispatchNativeResult)/,
        '',
      )
      .replace(
        /^import (?:android\.app\.Activity|android\.util\.Base64|java\.io\.(?:ByteArrayOutputStream|InputStream|OutputStream));\n/gm,
        '',
      )
      .replace(
        /^  private (?:static final int (?:CREATE|OPEN)_BACKUP_REQUEST|byte\[\] pendingBackup)[^;]*;\n/gm,
        '',
      );
  });
  patch(java + '/CardNestExportPlugin.java', (source) =>
    source
      .replace(
        /  @PluginMethod\n  public void shareBackup[\s\S]*?(?=  private File outputFile)/,
        '',
      )
      .replace(/^import (?:java\.util\.UUID|org\.json\.JSONObject);\n/gm, ''),
  );
} else {
  // Undo only candidate changes when the same generated project is synced for API 24.
  const manifest = root + '/AndroidManifest.xml';
  if (readFileSync(manifest, 'utf8').includes('android:name="' + host + '"')) {
    patch(manifest, (source) => source.replace(' android:name="' + host + '"', ''));
    patch(root + '/res/values/strings.xml', (source) =>
      source.replaceAll('>CardNest Backup Validation<', '>CardNest<'),
    );
    patch('android/variables.gradle', (source) =>
      source.replace(/\bminSdkVersion\s*=\s*26/, 'minSdkVersion = 24'),
    );
    patch('android/build.gradle', (source) =>
      source.replace("        classpath 'org.jetbrains.kotlin:kotlin-gradle-plugin:2.4.20'\n", ''),
    );
    patch('android/app/build.gradle', (source) =>
      source
        .replace(
          'applicationId "' + application + '.backupvalidation"',
          'applicationId "' + application + '"',
        )
        .replace(
          "        manifestPlaceholders += [dropboxCallbackScheme: 'db-cardnest-disabled']\n",
          '',
        )
        .replace("    compileOnly 'net.zetetic:sqlcipher-android:4.10.0@aar'\n", '')
        .replace("    compileOnly 'androidx.sqlite:sqlite:2.4.0'\n", ''),
    );
    // The isolated application is generated from tracked inputs and is not part of the API 24 shell.
    const { unlinkSync } = await import('node:fs');
    unlinkSync(java + '/CardNestBackupApplication.kt');
  }
}
