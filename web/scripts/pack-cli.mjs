#!/usr/bin/env node
/**
 * Packs ../cli into public/downloads/ and records what was packed (predev, prebuild).
 *
 *   public/downloads/autopsy-cli-<version>.tgz   npm pack output (prepack builds dist/)
 *   public/downloads/autopsy-cli-latest.tgz      a byte-identical copy
 *   app/release.json    { version, file, latest, integrity, size, builtAt, onRegistry }
 *   app/catalogue.json  the finding catalogue, read from the built CLI
 *
 * With CI set, any failure exits 1. Locally, a failure writes {"placeholder":true}
 * so the site still renders (without the tarball card).
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { gunzipSync } from 'node:zlib';

const web = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const cli = resolve(web, '../cli');
const downloads = join(web, 'public', 'downloads');
const releaseFile = join(web, 'app', 'release.json');
const catalogueFile = join(web, 'app', 'catalogue.json');
const PACKAGE = 'autopsy-cli';
const LATEST = 'autopsy-cli-latest.tgz';
/** Files the packed CLI cannot work (or, for the MIT notice, be redistributed) without. */
const REQUIRED = ['package/package.json', 'package/dist/cli.js', 'package/dist/index.js', 'package/LICENSE'];

function log(message) {
  process.stderr.write(`pack-cli: ${message}\n`);
}

/**
 * The environment for npm in cli/. Hosts such as Vercel build with NODE_ENV=production, which makes
 * npm omit devDependencies, and cli/ needs its own (typescript, @types/node) to build dist/ on prepack.
 */
function devEnv() {
  const env = { ...process.env, NODE_ENV: 'development', npm_config_include: 'dev' };
  for (const key of Object.keys(env)) {
    if (/^npm_config_(omit|production|only)$/i.test(key)) delete env[key];
  }
  return env;
}

function npm(args, cwd) {
  const isWindows = process.platform === 'win32';
  execFileSync(isWindows ? 'npm.cmd' : 'npm', args, {
    cwd,
    env: devEnv(),
    stdio: ['ignore', process.stderr, process.stderr],
    shell: isWindows,
  });
}

/** Dependencies of cli/ (devDependencies included) that cli/node_modules lacks. */
function missingDependencies(manifest) {
  const names = Object.keys({ ...manifest.dependencies, ...manifest.devDependencies });
  return names.filter((name) => !existsSync(join(cli, 'node_modules', ...name.split('/'), 'package.json')));
}

function writeJson(file, value) {
  writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
}

/** Entries of a .tgz (ustar + GNU long names) as name → bytes: enough to check what npm packed. */
function tarballEntries(tgz) {
  const tar = gunzipSync(tgz);
  const entries = new Map();
  let longName;
  for (let offset = 0; offset + 512 <= tar.length; ) {
    const header = tar.subarray(offset, offset + 512);
    if (header.every((byte) => byte === 0)) break;
    const field = (start, length) => header.subarray(start, start + length).toString('utf8').replace(/\0.*$/s, '');
    const size = Number.parseInt(field(124, 12).trim() || '0', 8);
    const type = field(156, 1);
    const body = tar.subarray(offset + 512, offset + 512 + size);
    if (type === 'L') {
      longName = body.toString('utf8').replace(/\0.*$/s, '');
    } else {
      const prefix = field(345, 155);
      entries.set(longName ?? (prefix ? `${prefix}/${field(0, 100)}` : field(0, 100)), body);
      longName = undefined;
    }
    offset += 512 + Math.ceil(size / 512) * 512;
  }
  return entries;
}

/**
 * Whether the npm registry serves this very tarball as name@version (build-time only; never at runtime).
 * A version under this name with other bytes is someone else's package, so it counts as not published:
 * the site must not send anyone to it.
 */
async function onRegistry(name, version, integrity) {
  try {
    const response = await fetch(`https://registry.npmjs.org/${encodeURIComponent(name)}/${encodeURIComponent(version)}`, {
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(5000),
    });
    if (response.status === 404) return false;
    if (!response.ok) return null;
    const published = await response.json();
    return published?.dist?.integrity === integrity;
  } catch {
    return null;
  }
}

async function pack() {
  const manifest = JSON.parse(readFileSync(join(cli, 'package.json'), 'utf8'));
  if (manifest.name !== PACKAGE) throw new Error(`cli/package.json names ${manifest.name}, expected ${PACKAGE}`);
  const absent = missingDependencies(manifest);
  if (absent.length > 0) {
    log(
      existsSync(join(cli, 'node_modules'))
        ? `cli/node_modules lacks ${absent.join(', ')}; running npm ci (with devDependencies) in cli/`
        : 'cli/node_modules is missing; running npm ci (with devDependencies) in cli/',
    );
    npm(['ci', '--include=dev', '--no-audit', '--no-fund'], cli);
    const stillMissing = missingDependencies(manifest);
    if (stillMissing.length > 0) throw new Error(`npm ci in cli/ did not install ${stillMissing.join(', ')}`);
  }

  mkdirSync(downloads, { recursive: true });
  for (const stale of readdirSync(downloads).filter((f) => f.endsWith('.tgz'))) rmSync(join(downloads, stale));

  log(`packing ${manifest.name}@${manifest.version} (prepack builds dist/)`);
  npm(['pack', '--pack-destination', downloads, '--no-audit', '--no-fund'], cli);

  const packed = readdirSync(downloads).filter((f) => f.endsWith('.tgz'));
  const file = packed.length === 1 ? packed[0] : undefined;
  if (!file) throw new Error(`expected exactly one tarball in ${downloads}, found ${packed.length}`);
  if (!file.startsWith(`${PACKAGE}-`)) throw new Error(`${file} is not named for ${PACKAGE}`);

  const tgz = readFileSync(join(downloads, file));
  const entries = tarballEntries(tgz);
  const missing = REQUIRED.filter((entry) => !entries.has(entry));
  if (missing.length > 0) throw new Error(`${file} lacks ${missing.join(', ')}`);

  const packedManifest = JSON.parse(String(entries.get('package/package.json')));
  if (packedManifest.version !== manifest.version) {
    throw new Error(`${file} holds version ${packedManifest.version}, cli/package.json says ${manifest.version}`);
  }

  copyFileSync(join(downloads, file), join(downloads, LATEST));
  const integrity = `sha512-${createHash('sha512').update(tgz).digest('base64')}`;
  const release = {
    version: manifest.version,
    file,
    latest: LATEST,
    integrity,
    size: tgz.length,
    builtAt: new Date().toISOString(),
    onRegistry: await onRegistry(manifest.name, manifest.version, integrity),
  };
  writeJson(releaseFile, release);
  log(`${file}: ${release.size} bytes, ${release.integrity}`);

  const { CATALOGUE } = await import(pathToFileURL(join(cli, 'dist', 'catalogue.js')).href);
  const catalogue = Object.entries(CATALOGUE).map(([code, entry]) => ({ code, ...entry }));
  if (catalogue.length === 0) throw new Error('the built CLI exports an empty finding catalogue');
  writeJson(catalogueFile, catalogue);
  log(`catalogue: ${catalogue.length} finding codes`);
}

try {
  await pack();
} catch (error) {
  const reason = error instanceof Error ? error.message : String(error);
  if (process.env.CI) {
    log(`FAILED: ${reason}`);
    process.exit(1);
  }
  log(`could not pack the CLI (${reason}); writing a placeholder release so the site still renders`);
  writeJson(releaseFile, { placeholder: true, reason });
}
