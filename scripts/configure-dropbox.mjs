import { readFileSync, writeFileSync } from 'node:fs';

// Explicit CI step, like Ping Metric's inject-env.js. Local development edits
// environment.development.ts directly; ordinary npm commands never rewrite keys.
const key = (process.env.DROPBOX_APP_KEY ?? '').trim();
if (!/^[a-z0-9]{15}$/.test(key)) {
  throw new Error('DROPBOX_APP_KEY must be a 15-character lowercase alphanumeric app key.');
}

const files = ['environment.production.ts', 'environment.github-pages.ts'];
// Validate every target before writing any file, so bad input cannot leave a
// partially configured checkout. Only the expected appKey property is replaced.
const updates = files.map((name) => {
  const file = new URL('../src/environments/' + name, import.meta.url);
  const source = readFileSync(file, 'utf8');
  const placeholder =
    /^([\t ]*appKey[\t ]*:[\t ]*)(['"])DROPBOX_APP_KEY_PLACEHOLDER\2(?=[\t ]*,)/gm;
  if ([...source.matchAll(placeholder)].length !== 1) {
    throw new Error(
      'Expected exactly one appKey placeholder in ' +
        name +
        '. Use a clean checkout for CI injection.',
    );
  }
  return {
    file,
    content: source.replace(placeholder, (_match, property) => property + JSON.stringify(key)),
  };
});

for (const { file, content } of updates) writeFileSync(file, content, 'utf8');
console.log(
  '[Dropbox] App key injected into production and GitHub Pages environments (value not printed).',
);
