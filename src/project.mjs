import { createHash, randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import * as fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);
const maxFile = 384 * 1024;
const maxTotal = 16 * 1024 * 1024;
const maxFiles = 3200;
const maxPatch = 512 * 1024;
const maxPatchFiles = 35;
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const skipDir = /^(node_modules|vendor|coverage|dist|build|_private|private|secrets?|credentials?|venv|__pycache__)$/i;
const sensitive = /(^[._-]*(?:id_(rsa|dsa|ed25519)|secrets?|credentials?|auth[-_.]?token)(?:[._-]|$)|\.(pem|key|p12|pfx|kdbx|sqlite3?|db)$)/i;
const textExtension = /\.(?:c|cpp|cs|h|hpp|m|go|rs|java|kt|swift|py|rb|php|lua|luau|js|mjs|cjs|jsx|ts|tsx|json|toml|ya?ml|xml|html|css|scss|md|txt|sh|ps1|cmd|bat|sql|graphql|vue|svelte)$/i;
const exactFiles = /^(Dockerfile|Makefile|Gemfile|Rakefile|LICENSE(?:\.[a-z]+)?)$/i;

function pathEqual(a, b) {
  return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
}

export function eligible(name) {
  const parts = name.split('/');
  if (parts.some((part) => !part || /[<>:"\\|?*\x00-\x1f]/.test(part) || /^[.]/.test(part) || /[. ]$/.test(part)
    || /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part) || skipDir.test(part) || sensitive.test(part))) return false;
  const leaf = parts.at(-1);
  return textExtension.test(leaf) || exactFiles.test(leaf);
}

function hasEmbeddedSecret(text) {
  return /-----BEGIN [A-Z ]*PRIVATE KEY-----|\b(?:gh[pousr]_[A-Za-z0-9]{30,}|sk-(?:proj-|ant-)?[A-Za-z0-9_-]{20,}|AKIA[A-Z0-9]{16})\b/.test(text);
}

async function noLinks(root, name) {
  const parts = name.split('/');
  let here = root;
  for (const [i, part] of parts.entries()) {
    here = path.join(here, part);
    const stat = await fs.lstat(here).catch((error) => {
      if (error.code === 'ENOENT') return null;
      throw error;
    });
    if (!stat) return null;
    if (stat.isSymbolicLink() || !pathEqual(await fs.realpath(here), here)) {
      throw new Error('A file or folder points outside its expected location.');
    }
    if (i < parts.length - 1 && !stat.isDirectory()) throw new Error('A parent path is not a directory.');
    if (i === parts.length - 1 && !stat.isFile()) throw new Error('The path is not a regular file.');
  }
  return here;
}

function gitEnv() {
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^GIT_/i.test(name)));
  return { ...env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null', GIT_OPTIONAL_LOCKS: '0' };
}

async function git(root, args) {
  const binary = process.platform === 'win32' ? 'git.exe' : 'git';
  const gitExe = (process.env.PATH ?? '').split(path.delimiter).filter(path.isAbsolute)
    .map((directory) => path.join(directory, binary)).find(existsSync);
  if (!gitExe) throw new Error('Git is not installed on PATH.');
  return run(gitExe, ['--no-pager', '-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=', ...args], {
    cwd: root, timeout: 8000, maxBuffer: 2 * 1024 * 1024, windowsHide: true, env: gitEnv()
  });
}

export async function resolveProject(input) {
  if (typeof input !== 'string' || input.length > 2048 || !path.isAbsolute(input) || /[\x00-\x1f]/.test(input)) {
    throw new Error('Enter the full path to a local Git repository.');
  }
  if (process.platform === 'win32' && !/^[A-z]:[\\/]/.test(input)) throw new Error('Choose a folder on a local drive.');
  const root = await fs.realpath(input).catch(() => null);
  if (!root || !pathEqual(root, path.resolve(input)) || !path.dirname(root) || path.dirname(root) === root) {
    throw new Error('Choose an existing local folder with its real path.');
  }
  if (!(await fs.stat(root)).isDirectory()) throw new Error('Select a directory.');
  const result = await git(root, ['rev-parse', '--show-toplevel']).catch(() => null);
  if (!result || !pathEqual(path.normalize(result.stdout.trim()), root)) {
    throw new Error('Select the root of a trusted Git repository. Install Git if it is missing.');
  }
  return root;
}

async function collect(root, names, source) {
  const files = new Map();
  let total = 0;
  for (const name of names) {
    if (!eligible(name)) continue;
    try {
      const file = await noLinks(root, name);
      if (!file) continue;
      const stat = await fs.stat(file);
      if (stat.size > maxFile) {
        if (source) continue;
        throw new RangeError('An output file exceeds the size limit.');
      }
      const bytes = await fs.readFile(file);
      const text = decoder.decode(bytes);
      if (text.includes('\0') || hasEmbeddedSecret(text)) {
        if (source) continue;
        throw new RangeError('A proposed file contains binary data or a recognizable secret.');
      }
      if (bytes.length > maxFile || total + bytes.length > maxTotal || files.size >= maxFiles) {
        throw new RangeError('The project is too large for one task. Use a smaller repository.');
      }
      total += bytes.length;
      files.set(name, bytes);
    } catch (error) {
      if (error instanceof RangeError || !source) throw error;
      if (error instanceof TypeError || /points outside|not a regular file|parent path/.test(error.message)) continue;
      throw error;
    }
  }
  return files;
}

export async function baseline(root) {
  if (!pathEqual(await resolveProject(root), root)) throw new Error('The project moved since it was added.');
  const { stdout } = await git(root, ['ls-files', '-z', '--cached']);
  const names = [...new Set(stdout.split('\0').filter(Boolean))].sort();
  return { files: await collect(root, names, true), tracked: new Set(names) };
}

export async function writeSnapshot(target, files) {
  for (const [name, contents] of files) {
    const item = path.join(target, name);
    await fs.mkdir(path.dirname(item), { recursive: true });
    await fs.writeFile(item, contents, { flag: 'wx' });
  }
}

async function outputNames(root, dir = root, prefix = '', names = [], counter = { entries: 0 }) {
  if (!pathEqual(await fs.realpath(dir), dir)) throw new Error('The working copy contains a linked directory.');
  for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
    const name = prefix + entry.name;
    if (++counter.entries > maxFiles * 2) throw new Error('The working copy contains too many output paths.');
    if (entry.name.startsWith('.') || skipDir.test(entry.name)) continue;
    if (entry.isSymbolicLink()) throw new Error('The working copy contains a linked file or folder.');
    if (entry.isDirectory()) await outputNames(root, path.join(dir, entry.name), name + '/', names, counter);
    if (entry.isFile() && eligible(name)) names.push(name);
  }
  return names.sort();
}

export function digest(bytes) {
  return bytes === null || bytes === undefined ? null : createHash('sha256').update(bytes).digest('hex');
}

export async function preparePatch(copy, before) {
  const after = await collect(copy, await outputNames(copy), false);
  const patch = [];
  let total = 0;
  for (const label of [...new Set([...before.files.keys(), ...after.keys()])].sort()) {
    const old = before.files.get(label) ?? null;
    const next = after.get(label) ?? null;
    if (digest(old) === digest(next)) continue;
    if (old === null && before.tracked.has(label)) throw new Error('Changes cannot replace excluded source files.');
    total += (old?.length ?? 0) + (next?.length ?? 0);
    if (total > maxPatch || patch.length >= maxPatchFiles) throw new Error('The proposed change is too large to review. Split it into smaller tasks.');
    patch.push({ label, before: old, after: next });
  }
  return patch;
}

export function publicPatch(patch) {
  return patch.map(({ label, before, after }) => ({
    label, type: before === null ? 'added' : after === null ? 'deleted' : 'modified',
    before: before === null ? null : decoder.decode(before),
    after: after === null ? null : decoder.decode(after)
  }));
}

export async function applyPatch(root, patch) {
  if (!pathEqual(await resolveProject(root), root)) throw new Error('The project moved since this task started.');
  for (const change of patch) {
    if (!eligible(change.label)) throw new Error('The proposal contains an unsupported file path.');
    const file = await noLinks(root, change.label);
    const now = file ? await fs.readFile(file) : null;
    if (digest(now) !== digest(change.before)) {
      throw new Error('The project changed since this task started. Review ' + change.label + ' and run the task again.');
    }
  }
  const performed = [];
  try {
    for (const change of patch) {
      const file = path.join(root, change.label);
      const existing = await noLinks(root, change.label);
      const now = existing ? await fs.readFile(existing) : null;
      if (digest(now) !== digest(change.before)) throw new Error('The project changed while applying this patch.');
      if (change.after === null) {
        await fs.unlink(file);
      } else {
        await fs.mkdir(path.dirname(file), { recursive: true });
        await noLinks(root, change.label);
        if (change.before === null) {
          await fs.writeFile(file, change.after, { flag: 'wx' });
        } else {
          await replaceFile(file, change.after, (await fs.stat(file)).mode);
        }
      }
      performed.push(change);
    }
  } catch (error) {
    const failed = [];
    for (const change of performed.reverse()) {
      try {
        const file = path.join(root, change.label);
        const existing = await noLinks(root, change.label);
        const now = existing ? await fs.readFile(existing) : null;
        if (digest(now) !== digest(change.after)) throw new Error('Concurrent change');
        if (change.before === null) await fs.unlink(file);
        else if (change.after === null) await fs.writeFile(file, change.before, { flag: 'wx' });
        else await replaceFile(file, change.before, (await fs.stat(file)).mode);
      } catch {
        failed.push(change.label);
      }
    }
    if (failed.length) throw new Error('Apply was interrupted. Review the current Git changes in ' + failed.join(', ') + '.');
    throw error;
  }
}

async function replaceFile(file, contents, mode) {
  const temp = path.join(path.dirname(file), '.megamind-' + randomUUID());
  try {
    await fs.writeFile(temp, contents, { flag: 'wx', mode });
    await fs.rename(temp, file);
  } finally {
    await fs.unlink(temp).catch(() => {});
  }
}
