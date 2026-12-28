import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const main = 'android/app/src/main';
const read = (path) => readFileSync(path, 'utf8');
const plugins = JSON.parse(read(main + '/assets/capacitor.plugins.json'));
const config = JSON.parse(read(main + '/assets/capacitor.config.json'));
const manifest = read(main + '/AndroidManifest.xml');
const gradle = read('android/app/build.gradle');
assert.equal(config.appId, 'com.actionanand.cardnest.app.backupvalidation');
assert.equal(config.plugins.CardNestBackupHost.namespace, 'cardnest-test');
for (const name of [
  '@capacitor-community/sqlite',
  '@capacitor/camera',
  '@capacitor/filesystem',
  '@capacitor/local-notifications',
  '@ng-ar/manual-backup',
  '@ng-ar/dropbox-sync',
]) {
  assert.equal(plugins.filter(({ pkg }) => pkg === name).length, 1, name);
}
assert.match(gradle, /applicationId "com\.actionanand\.cardnest\.app\.backupvalidation"/);
assert.match(gradle, /minifyEnabled true/);
assert.match(read('android/variables.gradle'), /\bminSdkVersion = 26\b/);
assert.match(manifest, /android:name="com.actionanand.cardnest.app.CardNestBackupApplication"/);
assert.doesNotMatch(manifest, /android\.permission\.(?:READ_SMS|RECEIVE_SMS)/);
const activity = read(main + '/java/com/actionanand/cardnest/app/MainActivity.java');
assert.match(activity, /registerPlugin\(CardNestBackupHostPlugin\.class\)/);
assert.match(
  activity,
  /registerPlugin\(com.actionanand.cardnest.app.sms.CardNestSmsPlugin\.class\)/,
);
assert.doesNotMatch(activity, /\b(?:saveBackup|openBackup)\(/);
console.log('Verified the isolated application ID, API level, permissions and generated bridges.');
