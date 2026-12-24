// Makes a folder for each product, from which a server can be installed without internet: images for Intel/AMD and ARM, settings, scripts and the install guide.
//   npm run release                             both products, both kinds of server
//   npm run release -- private-cloud amd64      only some: private-cloud, public-cloud, amd64, arm64
// Both products have the same image. What differs is in PRODUCTS.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { version } = JSON.parse(readFileSync(path.join(repo, 'package.json'), 'utf8'));
const PRODUCTS = {
  'private-cloud': { files: {} },
  // Docker adds a file of this name to compose.yml by itself.
  'public-cloud': { files: { 'compose.saas.yml': 'compose.override.yml', 'docs/INSTALL-PUBLIC-CLOUD.md': 'INSTALL-PUBLIC-CLOUD.md' } },
};
const KINDS = ['amd64', 'arm64'];
const chosen = process.argv.slice(2);
const stop = (message) => { console.error(message); process.exit(1); };
if (chosen.some((word) => !KINDS.includes(word) && !PRODUCTS[word])) stop(`Choose from: ${[...Object.keys(PRODUCTS), ...KINDS].join(', ')}. Nothing means all.`);
const pick = (all) => { const some = all.filter((word) => chosen.includes(word)); return some.length ? some : all; };
const [products, kinds] = [pick(Object.keys(PRODUCTS)), pick(KINDS)];

const docker = (...args) => execFileSync('docker', args, { cwd: repo, stdio: 'inherit' });
const compose = readFileSync(path.join(repo, 'compose.yml'), 'utf8').replaceAll('\r\n', '\n');
if (!compose.includes(`\${APP_VERSION:-${version}}`)) stop(`compose.yml does not name version ${version}. Change it there and in package.json together.`);
const others = [...new Set([...compose.matchAll(/^ {4}image: ((?:postgres|caddy):\S+)$/gm)].map((m) => m[1]))];
if (others.length !== 2) stop('compose.yml no longer names PostgreSQL and Caddy the way this script expects.');

if (!readFileSync(path.join(repo, 'compose.saas.yml'), 'utf8').includes(`\${APP_VERSION:-${version}}`)) stop(`compose.saas.yml does not name version ${version}.`);

const folderOf = (product) => path.join(repo, '.release', `lease-${product}-${version}`);
// Any product: a second one made later would put changed code under the same version.
for (const product of Object.keys(PRODUCTS)) if (existsSync(folderOf(product))) stop(`${folderOf(product)} exists already. A release is not changed afterwards: raise the version, or remove the folder.`);

const image = `lease-management:${version}`;
docker('buildx', 'build', '--platform', kinds.map((kind) => `linux/${kind}`).join(','), '-f', 'docker/Dockerfile', '-t', image, '.');
for (const kind of kinds) for (const other of others) docker('pull', '--quiet', '--platform', `linux/${kind}`, other);

// The images come with the folder. Without this rule Docker would look for a missing one on the internet, where anybody may have taken the name.
const packed = compose
  .replace(/^ {2}build: .*\n/m, '  pull_policy: ${PULL_POLICY:-never}\n')
  .replace(/^# Copy .*$/m, '# Installation: see INSTALL.md.');
if (packed.includes('build:')) stop('The build line of compose.yml was not found.');

const text = (file) => readFileSync(path.join(repo, file), 'utf8').replaceAll('\r\n', '\n');
for (const product of products) {
  // Under another name until it is complete.
  const out = `${folderOf(product)}.part`;
  rmSync(out, { recursive: true, force: true });
  mkdirSync(path.join(out, 'docker/certs'), { recursive: true });
  mkdirSync(path.join(out, 'branding'));
  for (const kind of kinds) docker('save', '--platform', `linux/${kind}`, '-o', path.join(out, `images-${kind}.tar`), image, ...others);
  writeFileSync(path.join(out, 'compose.yml'), packed.replace('  FILES_DIR: /files\n', `  FILES_DIR: /files\n  EDITION: ${product}\n`));
  const files = { 'compose.local.yml': 'compose.local.yml', 'docker/backup.sh': 'docker/backup.sh', 'docker/Caddyfile': 'docker/Caddyfile', 'docs/INSTALL.md': 'INSTALL.md', [`editions/${product}/.env.example`]: '.env.example', ...PRODUCTS[product].files };
  for (const [from, to] of Object.entries(files)) writeFileSync(path.join(out, to), text(from).replace(/^( {4}image: \$\{APP_IMAGE.*)$/gm, '$1\n    pull_policy: ${PULL_POLICY:-never}'));
  await finish(out);
}
for (const product of products) renameSync(`${folderOf(product)}.part`, folderOf(product));
console.log(`\nReady: ${products.map(folderOf).join(', ')}`);

/** The list of checksums, and what was made. */
async function finish(out) {
  const files = readdirSync(out, { recursive: true }).map(String).filter((file) => statSync(path.join(out, file)).isFile()).sort();
  const lines = [];
  for (const file of files) {
    const hash = createHash('sha256');
    for await (const chunk of createReadStream(path.join(out, file))) hash.update(chunk);
    lines.push(`${hash.digest('hex')}  ${file.replaceAll('\\', '/')}`);
  }
  writeFileSync(path.join(out, 'SHA256SUMS'), `${lines.join('\n')}\n`);
  console.log(`\n${path.basename(out, '.part')}\n${files.map((file) => `  ${file}  ${(statSync(path.join(out, file)).size / 1048576).toFixed(1)} MB`).join('\n')}`);
}
