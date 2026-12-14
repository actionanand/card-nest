import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, copyFileSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const key = 'abc123def456ghi';
const other = 'xyz123abc456def';

function run({ file, envKey, local = true } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'cardnest-dropbox-'));
  try {
    mkdirSync(join(root, 'scripts'));
    mkdirSync(join(root, 'src', 'environments'), { recursive: true });
    const script = join(root, 'scripts', 'configure-dropbox.mjs');
    copyFileSync(fileURLToPath(new URL('./configure-dropbox.mjs', import.meta.url)), script);
    if (file !== undefined) writeFileSync(join(root, '.env.dropbox.local'), file);
    const env = { ...process.env };
    delete env.DROPBOX_APP_KEY;
    if (envKey !== undefined) env.DROPBOX_APP_KEY = envKey;
    const result = spawnSync(process.execPath, [script, ...(local ? ['--local'] : [])], { env, encoding: 'utf8' });
    let generated = '';
    if (result.status === 0) generated = readFileSync(join(root, 'src/environments/dropbox-key.generated.ts'), 'utf8');
    return { ...result, generated };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test('local file loads without printing key', () => {
  const result = run({ file: 'DROPBOX_APP_KEY=' + key });
  assert.equal(result.status, 0);
  assert.ok(result.generated.includes(key));
  assert.match(result.stdout, /configured from .env.dropbox.local/);
  assert.ok(!result.stdout.includes(key));
});
test('blank environment falls back to local file', () => {
  const result = run({ file: 'DROPBOX_APP_KEY=' + key, envKey: ' ' });
  assert.equal(result.status, 0);
  assert.ok(result.generated.includes(key));
});
test('nonempty environment wins', () => {
  const result = run({ file: 'DROPBOX_APP_KEY=' + key, envKey: other });
  assert.equal(result.status, 0);
  assert.ok(result.generated.includes(other));
});
test('nonlocal build never reads developer file', () => {
  const result = run({ file: 'DROPBOX_APP_KEY=' + key, local: false });
  assert.equal(result.status, 0);
  assert.match(result.generated, /DROPBOX_APP_KEY = ''/);
});
test('missing file warns and empty file or invalid key fails', () => {
  const missing = run();
  assert.equal(missing.status, 0);
  assert.match(missing.stderr, /No app key configured/);
  assert.notEqual(run({ file: 'OTHER=1' }).status, 0);
  const invalid = run({ file: 'DROPBOX_APP_KEY=bad-value' });
  assert.notEqual(invalid.status, 0);
  assert.ok(!invalid.stderr.includes('bad-value'));
});
