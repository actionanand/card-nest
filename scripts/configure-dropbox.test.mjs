import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const key = 'abc123def456ghi';
const localKey = 'xyz123abc456def';
const placeholder = 'DROPBOX_APP_KEY_PLACEHOLDER';
const productionPath = 'src/environments/environment.production.ts';
const hostedPath = 'src/environments/environment.github-pages.ts';
const developmentPath = 'src/environments/environment.development.ts';
const generatedPath = 'src/environments/dropbox-key.generated.ts';
const localFilePath = '.env.dropbox.local';

function source(appKey = placeholder, quote = "'") {
  return `export const environment = {\n  enabled: false,\n  appKey: ${quote}${appKey}${quote},\n  directory: '/test-backups',\n};\n`;
}

function fixture(t, { production = source(), hosted = source(), legacy = true } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'cardnest-dropbox-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'scripts'));
  mkdirSync(join(root, 'src', 'environments'), { recursive: true });
  const script = join(root, 'scripts', 'configure-dropbox.mjs');
  copyFileSync(fileURLToPath(new URL('./configure-dropbox.mjs', import.meta.url)), script);

  const files = {
    [productionPath]: production,
    [hostedPath]: hosted,
    [developmentPath]: source(localKey),
    [generatedPath]: legacy ? `export const DROPBOX_APP_KEY = '${localKey}';\n` : null,
    [localFilePath]: legacy ? `DROPBOX_APP_KEY=${localKey}\n` : null,
  };
  for (const [path, content] of Object.entries(files)) {
    if (content !== null) writeFileSync(join(root, path), content);
  }

  function snapshot() {
    return Object.fromEntries(
      Object.keys(files).map((path) => [
        path,
        existsSync(join(root, path)) ? readFileSync(join(root, path), 'utf8') : null,
      ]),
    );
  }

  function run(envKey = key) {
    const env = { ...process.env };
    delete env.DROPBOX_APP_KEY;
    if (envKey !== null) env.DROPBOX_APP_KEY = envKey;
    // Running outside the fixture also checks that targets are script-relative.
    return spawnSync(process.execPath, [script], { cwd: tmpdir(), env, encoding: 'utf8' });
  }

  return { run, snapshot, before: snapshot() };
}

function assertRejectedWithoutWrites(project, envKey = key) {
  const result = project.run(envKey);
  assert.notEqual(result.status, 0);
  assert.deepEqual(project.snapshot(), project.before);
  assert.ok(!(result.stdout + result.stderr).includes(key));
  assert.ok(!(result.stdout + result.stderr).includes(localKey));
  return result;
}

test('injects production and hosted Pages while preserving local development and legacy files', (t) => {
  const project = fixture(t);
  const result = project.run();
  assert.equal(result.status, 0, result.stderr);
  const after = project.snapshot();
  for (const path of [productionPath, hostedPath]) {
    assert.equal(after[path], source().replace(`'${placeholder}'`, JSON.stringify(key)));
  }
  for (const path of [developmentPath, generatedPath, localFilePath]) {
    assert.equal(after[path], project.before[path]);
  }
  assert.ok(!(result.stdout + result.stderr).includes(key));
  assert.ok(!(result.stdout + result.stderr).includes(localKey));
});

test('trims the supplied key and supports double-quoted placeholders with spacing', (t) => {
  const production = source(placeholder, '"').replace('  appKey: ', '\tappKey  :\t');
  const project = fixture(t, { production, legacy: false });
  const result = project.run(` \t${key}\n`);
  assert.equal(result.status, 0, result.stderr);
  const after = project.snapshot();
  assert.equal(after[productionPath], production.replace(`"${placeholder}"`, JSON.stringify(key)));
  assert.equal(after[hostedPath], source().replace(`'${placeholder}'`, JSON.stringify(key)));
  assert.equal(after[generatedPath], null);
  assert.equal(after[localFilePath], null);
  assert.ok(!(result.stdout + result.stderr).includes(key));
});

for (const [label, envKey] of [
  ['missing', null],
  ['empty', ''],
  ['blank', ' \t\n'],
]) {
  test(`rejects a ${label} CI key without falling back to local files`, (t) => {
    assertRejectedWithoutWrites(fixture(t), envKey);
  });
}

for (const [label, envKey] of [
  ['short', 'abc123'],
  ['long', `${key}a`],
  ['uppercase', key.toUpperCase()],
  ['punctuation', 'abc123def456gh-'],
  ['source injection', "'; throw new Error('injected'); //"],
]) {
  test(`rejects a ${label} key without writing files or logging the value`, (t) => {
    const result = assertRejectedWithoutWrites(fixture(t), envKey);
    assert.ok(!(result.stdout + result.stderr).includes(envKey));
  });
}

test('validates both files before writing when the hosted Pages placeholder is missing', (t) => {
  const hosted = source().replace('appKey:', 'unrelatedKey:');
  assertRejectedWithoutWrites(fixture(t, { hosted }));
});

test('does not overwrite a key already entered in the production environment', (t) => {
  assertRejectedWithoutWrites(fixture(t, { production: source(localKey) }));
});

test('rejects duplicate placeholders before modifying either target', (t) => {
  const hosted = source().replace('  directory:', `  appKey: '${placeholder}',\n  directory:`);
  assertRejectedWithoutWrites(fixture(t, { hosted }));
});

test('does not partially update production if the hosted Pages file is absent', (t) => {
  assertRejectedWithoutWrites(fixture(t, { hosted: null }));
});

test('requires fresh placeholders for another injection instead of replacing existing values', (t) => {
  const project = fixture(t);
  const first = project.run();
  assert.equal(first.status, 0, first.stderr);
  const injected = project.snapshot();
  const second = project.run(localKey);
  assert.notEqual(second.status, 0);
  assert.deepEqual(project.snapshot(), injected);
  assert.ok(!(second.stdout + second.stderr).includes(key));
  assert.ok(!(second.stdout + second.stderr).includes(localKey));
});
