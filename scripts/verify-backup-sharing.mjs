import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const root = 'android/app/src/main';
const plugin = readFileSync(
  `${root}/java/com/actionanand/cardnest/app/CardNestExportPlugin.java`,
  'utf8',
);
const method = plugin.slice(
  plugin.indexOf('public void shareBackup'),
  plugin.indexOf('private File outputFile'),
);

test('backup delivery validates a complete encrypted envelope and writes only a private .cnbak handoff file', () => {
  assert.ok(method.includes('cardnest-encrypted-backup'));
  assert.ok(method.includes('AES-GCM'));
  assert.ok(method.includes('PBKDF2-SHA256'));
  assert.ok(method.includes('getContext().getCacheDir(), "exports/backups"'));
  assert.ok(method.includes('uniqueBackupFile'));
  assert.ok(method.includes('".partial"'));
  assert.ok(method.includes('output.getFD().sync()'));
  assert.ok(method.includes('UUID.randomUUID'));
  assert.ok(method.includes('FileProvider.getUriForFile'));
  assert.ok(method.includes('application/octet-stream'));
  assert.ok(!method.includes('saveToDownloads'));
  assert.ok(!method.includes('passphrase'));
});
test('the chooser grants temporary read access through the existing nonexported provider', () => {
  const share = plugin.slice(
    plugin.indexOf('private void share('),
    plugin.indexOf('private static class SavedExport'),
  );
  assert.ok(share.includes('Intent.ACTION_SEND'));
  assert.ok(share.includes('Intent.EXTRA_STREAM'));
  assert.ok(share.includes('setClipData'));
  assert.ok(share.includes('FLAG_GRANT_READ_URI_PERMISSION'));
  assert.ok(!share.includes('FLAG_GRANT_WRITE_URI_PERMISSION'));
  assert.ok(share.includes('Intent.createChooser'));
  const manifest = readFileSync(`${root}/AndroidManifest.xml`, 'utf8');
  assert.match(
    manifest,
    /android:authorities="\$\{applicationId\}\.exports\.fileprovider"[\s\S]*?android:exported="false"[\s\S]*?android:grantUriPermissions="true"/,
  );
  assert.ok(
    readFileSync(`${root}/res/xml/card_nest_file_paths.xml`, 'utf8').includes(
      'path="exports/backups/"',
    ),
  );
});
