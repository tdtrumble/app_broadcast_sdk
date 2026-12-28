import { lstat, mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { randomUUID } from 'node:crypto';
import { appIds, checkPng, decisions, digest, limits, openRelease, parseJson, seal, validate } from '../protocol/contract.mjs';

export function git(root, args) {
  const result = spawnSync('git', ['-C', root, ...args], { encoding: 'utf8', windowsHide: true });
  if (result.status !== 0) throw new Error(result.stderr?.trim() || result.error?.message || 'Git command failed');
  return result.stdout.trim();
}

async function localPath(root, name, create = false) {
  let current = root;
  const parts = name.split('/');
  for (const [i, part] of parts.entries()) {
    if (!/^[a-z0-9_.-]+$/.test(part) || part === '.' || part === '..') throw new Error('Unsafe content path');
    current = join(current, part);
    const stat = await lstat(current).catch(e => {
      if (e.code !== 'ENOENT') throw e;
    });
    if (stat?.isSymbolicLink() || (stat && (i === parts.length - 1 ? !stat.isFile() : !stat.isDirectory()))) {
      throw new Error('Unexpected file type: ' + current);
    }
    if (!stat && create && i < parts.length - 1) await mkdir(current);
  }
  return current;
}

async function atomic(path, bytes) {
  const temp = join(dirname(path), '.' + basename(path) + '.' + randomUUID());
  try {
    await writeFile(temp, bytes, { flag: 'wx' });
    await rename(temp, path);
  } finally { await unlink(temp).catch(e => { if (e.code !== 'ENOENT') throw e; }); }
}

const exists = async path => lstat(path).then(() => true, e => {
  if (e.code !== 'ENOENT') throw e;
  return false;
});

export async function openLocal(root, app) {
  if (!appIds.includes(app)) throw new Error('Unknown app');
  const file = await localPath(root, 'v1/' + app + '.json');
  if (await exists(file)) {
    const wire = parseJson(await readFile(file));
    return parseJson(Buffer.from(wire.payload, 'base64url'));
  }
  const draft = await localPath(root, 'drafts/' + app + '.json');
  return parseJson(await readFile(draft));
}

export function imageMetadata(bytes) {
  const sha256 = digest(bytes);
  const image = { path: 'assets/' + sha256 + '.png', sha256, bytes: bytes.length };
  checkPng(bytes, image);
  return image;
}

export async function release({ root, app, manifest, privateKey, images = {}, expected, confirm = false, now = Date.now() }) {
  root = resolve(root);
  if (resolve(git(root, ['rev-parse', '--show-toplevel'])) !== root) throw new Error('Select the content Git root');
  if (!appIds.includes(app)) throw new Error('Unknown app');
  validate(manifest, app);
  const name = 'v1/' + app + '.json';
  const path = await localPath(root, name);
  const oldWire = await exists(path) ? await readFile(path) : null;
  const current = oldWire && digest(oldWire);
  if (expected !== undefined && expected !== current) throw new Error('Content changed since review. Review again.');
  const trust = parseJson(await readFile(await localPath(root, 'trust.json')));
  const keyPath = resolve(privateKey);
  const rel = relative(root, keyPath);
  if (!rel || (!isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep))) throw new Error('Private key must be outside content');
  try {
    git(dirname(keyPath), ['rev-parse', '--show-toplevel']);
  } catch {
    // A key outside any checkout is the expected case.
    const candidate = seal(manifest, await readFile(keyPath));
    openRelease(candidate, app, trust, now);
    const prior = oldWire && parseJson(Buffer.from(parseJson(oldWire).payload, 'base64url'));
    if (prior && manifest.sequence <= prior.sequence) throw new Error('Release sequence must advance, including rollback');
    const changed = new Map();
    for (const { image } of manifest.announcements) {
      if (!image) continue;
      const imagePath = await localPath(root, image.path);
      if (await exists(imagePath)) checkPng(await readFile(imagePath), image);
      else {
        if (!Object.hasOwn(images, image.path)) throw new Error('Missing PNG: ' + image.path);
        changed.set(image.path, checkPng(Buffer.from(images[image.path]), image));
      }
    }
    changed.set(name, candidate);
    if (confirm) {
      const lock = join(root, '.publisher', 'publish.lock');
      await mkdir(dirname(lock), { recursive: true });
      await writeFile(lock, '', { flag: 'wx' });
      try {
        const live = await exists(path) ? digest(await readFile(path)) : null;
        if (live !== current) throw new Error('Content changed since review');
        for (const [file, bytes] of changed) {
          const output = await localPath(root, file, true);
          if (file !== name && await exists(output)) {
            if (digest(await readFile(output)) !== digest(bytes)) throw new Error('Existing asset conflicts: ' + file);
            continue;
          }
          await atomic(output, bytes);
        }
      } finally { await unlink(lock); }
    }
    return { expected: current, previous: prior, proposed: manifest, paths: [...changed.keys()] };
  }
  throw new Error('Private key must be outside Git checkouts');
}

export function commitRelease(root, app, paths, message) {
  if (!appIds.includes(app) || !paths.includes('v1/' + app + '.json') ||
    paths.some(p => p !== 'v1/' + app + '.json' && !/^assets\/[a-f0-9]{64}\.png$/.test(p))) throw new Error('Unexpected release paths');
  if (git(root, ['diff', '--name-only', '--diff-filter=U'])) throw new Error('Resolve merge conflicts before committing');
  if (git(root, ['diff', '--cached', '--name-only', '--', ...paths])) throw new Error('Release paths already have staged edits');
  // Intent-to-add makes new release files visible to a path-limited commit.
  git(root, ['add', '-N', '--', ...paths]);
  return git(root, ['commit', '--only', '-m', message, '--', ...paths]);
}

export function pushRelease(root, remote, branch, app) {
  if (!appIds.includes(app) || !/^[a-zA-Z0-9][\w.-]*$/.test(remote) ||
    branch !== git(root, ['branch', '--show-current'])) throw new Error('Select the current branch and a configured remote');
  git(root, ['remote', 'get-url', remote]);
  const ref = 'refs/heads/' + branch;
  const [upstream] = git(root, ['ls-remote', '--exit-code', remote, ref]).split(/\s+/);
  git(root, ['merge-base', '--is-ancestor', upstream, 'HEAD']);
  const outgoing = git(root, ['log', '--format=', '--name-only', upstream + '..HEAD']).split(/\s*\n\s*/).filter(Boolean);
  if (outgoing.some(p => p !== 'v1/' + app + '.json' && !/^assets\/[a-f0-9]{64}\.png$/.test(p))) {
    throw new Error('Outgoing commits include paths outside the selected app release');
  }
  return git(root, ['push', remote, 'HEAD:' + ref]);
}

export function preview(manifest, context, history) {
  validate(manifest);
  return decisions(manifest, context, history);
}

export function restore(root, commit, app) {
  if (!/^[0-9a-f]{7,40}$/.test(commit) || !appIds.includes(app)) throw new Error('Expected a commit hash and app ID');
  const prior = JSON.parse(git(root, ['show', commit + ':v1/' + app + '.json']));
  return parseJson(Buffer.from(prior.payload, 'base64url'));
}
