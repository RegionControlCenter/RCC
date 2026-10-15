#!/usr/bin/env node
// Rebuild the entire pinned original frontend, not a hand-selected screen set.
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const integration = path.join(repo, 'integration/argocd-original');
const lock = JSON.parse(fs.readFileSync(path.join(integration, 'upstream-lock.json'), 'utf8'));
const { values } = parseArgs({
  options: {
    source: { type: 'string' },
    cache: { type: 'string' },
    'verify-only': { type: 'boolean' },
    ensure: { type: 'boolean' },
  },
});
const cache = path.resolve(values.cache || path.join(repo, '.artifacts/argocd-original'));
fs.mkdirSync(cache, { recursive: true });
const digest = (value) => createHash('sha256').update(value).digest('hex');
const output = path.join(repo, 'public/argocd-assets/v3.5.5');
const integrationSha256 = digest(
  [
    ...fs
      .readdirSync(integration)
      .sort()
      .map((file) => [file, fs.readFileSync(path.join(integration, file))]),
    ['build-argocd-original.mjs', fs.readFileSync(fileURLToPath(import.meta.url))],
  ]
    .map(([file, bytes]) => file + '\0' + digest(bytes))
    .join('\n'),
);
if (values.ensure) {
  try {
    const manifest = JSON.parse(fs.readFileSync(path.join(output, 'manifest.json'), 'utf8'));
    if (
      manifest.integrationSha256 !== integrationSha256 ||
      manifest.version !== lock.version ||
      manifest.sourceSha256 !== lock.uiTreeSha256 ||
      manifest.archiveSha256 !== lock.archiveSha256 ||
      !manifest.files?.length
    )
      throw Error('stale build');
    for (const item of manifest.files) {
      const file = path.resolve(output, item.path);
      if (!file.startsWith(output + path.sep) || digest(fs.readFileSync(file)) !== item.sha256)
        throw Error('changed build file');
    }
    console.log(
      JSON.stringify({ verifiedBuild: true, files: manifest.files.length, version: lock.version }),
    );
    process.exit(0);
  } catch {
    /* Missing, stale or changed files must be rebuilt from the pinned source. */
  }
}
let source = values.source && path.resolve(values.source);
if (!source) {
  const archive = path.join(cache, 'v3.5.5.tar.gz');
  if (!fs.existsSync(archive)) {
    const response = await fetch(lock.archive, { signal: AbortSignal.timeout(60000) });
    if (!response.ok) throw Error('Original source download failed');
    const bytes = Buffer.from(await response.arrayBuffer());
    if (digest(bytes) !== lock.archiveSha256) throw Error('Original archive checksum mismatch');
    fs.writeFileSync(archive, bytes);
  }
  if (digest(fs.readFileSync(archive)) !== lock.archiveSha256)
    throw Error('Original archive checksum mismatch');
  const extracted = path.join(cache, 'source');
  fs.mkdirSync(extracted, { recursive: true });
  source = path.join(extracted, 'ui');
  if (!fs.existsSync(source))
    execFileSync(
      'tar',
      [
        '-xzf',
        archive,
        '--strip-components=1',
        '-C',
        extracted,
        'argo-cd-3.5.5/ui',
        'argo-cd-3.5.5/LICENSE',
      ],
      { stdio: 'inherit' },
    );
}
function files(directory, base = directory) {
  return fs
    .readdirSync(directory, { withFileTypes: true })
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    .flatMap((entry) => {
      if (['node_modules', 'dist', '.cache'].includes(entry.name)) return [];
      const name = path.join(directory, entry.name);
      if (entry.isSymbolicLink() && !fs.realpathSync(name).startsWith(base + path.sep))
        throw Error('Original source link escapes the UI tree');
      return entry.isDirectory()
        ? files(name, base)
        : entry.isFile() || (entry.isSymbolicLink() && fs.statSync(name).isFile())
          ? [path.relative(base, name).split(path.sep).join('/')]
          : [];
    });
}
const originals = files(source).sort();
const tree = digest(
  originals
    .map((file) => file + '\0' + digest(fs.readFileSync(path.join(source, file))))
    .join('\n'),
);
if (tree !== lock.uiTreeSha256 || originals.length !== lock.uiFileCount)
  throw Error('Original UI source tree differs from the pinned upstream');
if (digest(fs.readFileSync(path.join(source, 'pnpm-lock.yaml'))) !== lock.pnpmLockSha256)
  throw Error('Original dependency lock changed');
if (values['verify-only']) {
  console.log(JSON.stringify({ verified: true, files: originals.length, sha256: tree }));
  process.exit(0);
}
if (!fs.existsSync(path.join(source, 'node_modules/webpack-cli'))) {
  execFileSync('corepack', ['pnpm', 'install', '--frozen-lockfile', '--ignore-scripts'], {
    cwd: source,
    stdio: 'inherit',
  });
}
const buildEnv = {
  ...process.env,
  NODE_ENV: 'production',
  RCC_ARGO_UI_SOURCE: source,
  RCC_ARGO_UI_OUTPUT: output,
};
delete buildEnv.CODECOV_TOKEN;
execFileSync(
  process.execPath,
  [
    path.join(source, 'node_modules/webpack-cli/bin/cli.js'),
    '--config',
    path.join(integration, 'webpack.cjs'),
  ],
  {
    cwd: source,
    stdio: 'inherit',
    env: buildEnv,
  },
);
fs.copyFileSync(path.join(source, '../LICENSE'), path.join(output, 'LICENSE'));
const entries = [];
function built(directory) {
  for (const item of fs.readdirSync(directory, { withFileTypes: true })) {
    const name = path.join(directory, item.name);
    if (item.isDirectory()) built(name);
    else if (item.isFile())
      entries.push({
        path: path.relative(output, name).split(path.sep).join('/'),
        sha256: digest(fs.readFileSync(name)),
        bytes: fs.statSync(name).size,
      });
  }
}
built(output);
entries.sort((a, b) => a.path.localeCompare(b.path));
const entry = fs.readFileSync(path.join(output, 'rcc-argocd.js'));
const manifest = {
  version: lock.version,
  sourceSha256: tree,
  archiveSha256: lock.archiveSha256,
  integrationSha256,
  entryIntegrity: 'sha384-' + createHash('sha384').update(entry).digest('base64'),
  files: entries,
};
fs.writeFileSync(path.join(output, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
console.log(
  JSON.stringify({
    originalFiles: originals.length,
    sourceSha256: tree,
    builtFiles: entries.length,
    output,
  }),
);
