import { lstat, mkdir, mkdtemp, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { appIds, checkPng, limits, openRelease, parseJson } from './contract.mjs';

export async function safeRead(root, name, maxBytes) {
  const parts = name.split('/');
  if (!parts.every(p => /^[a-z0-9_.-]+$/.test(p) && p !== '.' && p !== '..')) throw new Error('Invalid content path');
  let current = await realpath(root);
  for (const part of parts) {
    current = join(current, part);
    const entry = await lstat(current);
    if (entry.isSymbolicLink()) throw new Error('Content symlink rejected: ' + name);
  }
  const file = await lstat(current);
  if (!file.isFile() || file.size > maxBytes) throw new Error('Invalid file size or type: ' + name);
  const bytes = await readFile(current);
  if (bytes.length > maxBytes) throw new Error('File exceeds bound: ' + name);
  return bytes;
}

export async function build(root, output, now = Date.now()) {
  const trust = parseJson(await safeRead(root, 'trust.json', 65536));
  const files = new Map();
  for (const app of appIds) {
    const name = 'v1/' + app + '.json';
    const wire = await safeRead(root, name, limits.manifest);
    const { manifest } = openRelease(wire, app, trust, now);
    files.set(name, wire);
    for (const { image } of manifest.announcements) {
      if (!image) continue;
      const png = files.get(image.path) ?? await safeRead(root, image.path, limits.asset);
      files.set(image.path, checkPng(png, image));
    }
  }
  const target = resolve(output);
  try { await lstat(target); throw new Error('Build output already exists: ' + target); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  await mkdir(dirname(target), { recursive: true });
  const stage = await mkdtemp(join(dirname(target), '.broadcast-build-'));
  try {
    for (const [name, bytes] of files) {
      const path = join(stage, name);
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, bytes, { flag: 'wx' });
    }
    await rename(stage, target);
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
  return [...files.keys()];
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { console.log((await build(dirname(fileURLToPath(import.meta.url)), process.argv[2] ?? 'dist')).join('\n')); }
  catch (error) { console.error(error.message); process.exitCode = 1; }
}
