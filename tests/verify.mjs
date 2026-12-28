import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from '../protocol/build.mjs';
import { appIds, checkPng, decisions, digest, openRelease, seal, validate } from '../protocol/contract.mjs';
import { listen } from '../publisher/desktop.mjs';
import { git, imageMetadata, preview, pushRelease } from '../publisher/release.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const sdk = dirname(here);
const [directoryArg, csharp, dart, consumer, contentSibling] = process.argv.slice(2);
if (!directoryArg) throw new Error('Supply an isolated verification directory');
const directory = resolve(directoryArg);
const content = join(directory, 'content');
const site = join(directory, 'site');
const shell = (command, args, cwd) => new Promise((ok, reject) => {
  const process = spawn(command, args, { cwd, stdio: 'inherit', windowsHide: true });
  process.on('error', reject);
  process.on('close', code => code === 0 ? ok() : reject(new Error(command + ' exited with ' + code)));
});

const fixtures = join(here, 'fixtures', 'decisions.json');
const fixture = JSON.parse(await readFile(fixtures, 'utf8'));
for (const test of fixture.cases) {
  const manifest = { ...fixture.manifest, announcements: [{ ...fixture.notice, ...test.notice }] };
  validate(manifest);
  const context = { ...fixture.context, ...test.context };
  assert.equal(decisions(manifest, context, test.history, new Set(test.busy))[0].reason, test.expected, test.name);
}
const ordered = { ...fixture.manifest, announcements: [
  { ...fixture.notice, id: 'b' }, { ...fixture.notice, id: 'a' }, { ...fixture.notice, id: 'z', priority: 8 },
] };
assert.deepEqual(preview(ordered, fixture.context, {}).map(x => x.id), ['z', 'a', 'b']);
console.log('Publisher decision fixtures passed:', fixture.cases.length, 'plus priority ordering');

if (contentSibling && contentSibling !== '-') {
  for (const file of ['contract.mjs', 'build.mjs']) {
    assert.deepEqual(await readFile(join(sdk, 'protocol', file)), await readFile(join(contentSibling, file)), file + ' drift');
  }
}
await mkdir(join(content, 'drafts'), { recursive: true });
await mkdir(join(content, 'v1'));
await mkdir(join(content, 'assets'));
await mkdir(join(directory, 'keys'));
git(content, ['init', '-b', 'main']);
git(content, ['config', 'user.name', 'App Broadcast Fixture']);
git(content, ['config', 'user.email', 'fixture@example.invalid']);
const key = generateKeyPairSync('rsa', { modulusLength: 3072, publicExponent: 65537 });
const jwk = key.publicKey.export({ format: 'jwk' });
const pem = key.privateKey.export({ type: 'pkcs8', format: 'pem' });
const privateKey = join(directory, 'keys', 'ephemeral.pem');
await writeFile(privateKey, pem, { flag: 'wx', mode: 0o600 });
const trust = Object.fromEntries(appIds.map(app => [app, { fixture: jwk }]));
await writeFile(join(content, 'trust.json'), JSON.stringify(trust));
await writeFile(join(content, 'README.md'), 'Excluded from deploy output');
await writeFile(join(content, 'AGENTS.md'), 'Excluded from deploy output');
await writeFile(join(content, '.gitignore'), '.publisher/\n');
await writeFile(join(content, 'assets', 'unreferenced.png'), 'Excluded from deploy output');
const now = Date.now();
const issuedAt = new Date(now - 1000).toISOString();
const expiresAt = new Date(now + 14 * 86400000).toISOString();
const base = { protocol: 1, sequence: 1, keyId: 'fixture', issuedAt, expiresAt, announcements: [], flags: {} };
for (const app of appIds) {
  const draft = contentSibling && contentSibling !== '-'
    ? JSON.parse(await readFile(join(contentSibling, 'drafts', app + '.json'), 'utf8'))
    : { ...base, appId: app };
  assert.equal(validate(draft, app).announcements.length, 0);
  assert.deepEqual(draft.flags, {});
  await writeFile(join(content, 'drafts', app + '.json'), JSON.stringify(draft));
}
await assert.rejects(build(content, site));
await assert.rejects(readFile(join(site, 'v1', 'mewjong.json')));
git(content, ['add', '--', '.gitignore', 'trust.json', 'drafts', 'README.md', 'AGENTS.md', 'assets/unreferenced.png']);
git(content, ['commit', '-m', 'Seed disposable content']);
const remote = join(directory, 'remote.git');
git(directory, ['init', '--bare', '-b', 'main', remote]);
git(content, ['remote', 'add', 'fixture', remote]);
git(content, ['push', 'fixture', 'main']);

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aQZ0AAAAASUVORK5CYII=', 'base64');
const image = imageMetadata(png);
const announcement = { id: 'fixture-notice', revision: 1, title: 'Synthetic test', body: 'Fixture only', image };
const manifest = { ...base, appId: 'mewjong', announcements: [announcement], flags: { example: true }, optionalFixture: { preserve: true } };
const context = { ...fixture.context, now: new Date(now).toISOString() };
const images = { [image.path]: png.toString('base64') };
const publication = await listen({ root: content, privateKey, draftDirectory: join(directory, 'local-drafts') });
const endpoint = new URL(publication.url);

async function api(path, payload, app = 'mewjong') {
  const response = await fetch(new URL(path, endpoint), {
    method: 'POST', headers: { Authorization: 'Bearer ' + endpoint.hash.slice(1), 'Content-Type': 'application/json' },
    body: JSON.stringify({ app, ...payload }),
  });
  const result = await response.json();
  assert.ok(response.ok, result.error);
  return result;
}
let firstCommit;
try {
  for (const path of ['/', '/ui.mjs', '/desktop.css']) assert.equal((await fetch(new URL(path, endpoint))).status, 200);
  assert.equal((await fetch(new URL('/open', endpoint), { method: 'POST' })).status, 403);
  assert.equal((await api('/open', {})).manifest.announcements.length, 0);
  assert.deepEqual(await api('/image', { bytes: png.toString('base64') }), image);
  await api('/save-draft', { manifest, images });
  assert.deepEqual((await api('/read-draft', {})).manifest, manifest);
  assert.equal((await api('/preview', { manifest, context }))[0].reason, null);
  const checked = await api('/review', { manifest, images });
  await assert.rejects(readFile(join(content, 'v1', 'mewjong.json')));
  await api('/publish', { review: checked.review });
  const initial = openRelease(await readFile(join(content, 'v1', 'mewjong.json')), 'mewjong', trust, now);
  assert.deepEqual(initial.manifest, manifest);
  await writeFile(join(content, 'README.md'), 'Unrelated staged work');
  git(content, ['add', '--', 'README.md']);
  await api('/commit', { message: 'Publish synthetic fixture' });
  assert.equal(git(content, ['diff', '--cached', '--name-only']), 'README.md');
  firstCommit = git(content, ['rev-parse', 'HEAD']);
  await api('/push', { remote: 'fixture', branch: 'main' });
  assert.equal(git(remote, ['rev-parse', 'main']), firstCommit);

  for (const app of ['ora', 'swisher']) {
    const dryRun = await api('/review', { manifest: { ...base, appId: app } }, app);
    await api('/publish', { review: dryRun.review }, app);
  }
  const paths = await build(content, site, now);
  assert.deepEqual([...paths].sort(), [image.path, ...appIds.map(id => 'v1/' + id + '.json')].sort());
  assert.deepEqual((await readdir(site)).sort(), ['assets', 'v1']);
  assert.deepEqual(await readdir(join(site, 'assets')), [image.sha256 + '.png']);

  const revised = { ...manifest, sequence: 2, announcements: [{ ...announcement, revision: 2 }] };
  const review = await api('/review', { manifest: revised });
  await api('/publish', { review: review.review });
  await assert.rejects(api('/review', { manifest }), /sequence must advance/);
  const restored = await api('/restore', { commit: firstCommit });
  assert.deepEqual(restored, manifest);
  const rollback = await api('/review', { manifest: { ...restored, sequence: 3 } });
  await api('/publish', { review: rollback.review });
  assert.equal(openRelease(await readFile(join(content, 'v1', 'mewjong.json')), 'mewjong', trust, now).manifest.sequence, 3);
  assert.throws(() => pushRelease(content, 'fixture', 'main', 'bad-id'));
} finally {
  publication.server.closeAllConnections();
  await new Promise(resolve => publication.server.close(resolve));
}
console.log('Publisher HTTP UI and author → preview → dry run → sign → scoped commit/push → rollback passed');

const original = await readFile(join(site, 'v1', 'mewjong.json'));
const envelope = JSON.parse(original);
const payload = JSON.parse(Buffer.from(envelope.payload, 'base64url'));
payload.announcements[0].body = 'Tampered text';
envelope.payload = Buffer.from(JSON.stringify(payload)).toString('base64url');
const tampered = Buffer.from(JSON.stringify(envelope));
const revised = { ...manifest, sequence: 2, announcements: [{ ...announcement, revision: 2 }] };
const newer = { ...revised, sequence: 3 };
const alteredSequence = seal({ ...manifest, flags: { example: false } }, pem);
assert.throws(() => openRelease(tampered, 'mewjong', trust, now), /signature/);
assert.throws(() => openRelease(original, 'ora', trust, now), /app ID/);
assert.throws(() => openRelease(original, 'mewjong', {}, now), /Untrusted/);
assert.throws(() => openRelease(original, 'mewjong', trust, Date.parse(expiresAt)), /validity/);
assert.throws(() => validate({ ...manifest, announcements: [{ ...announcement, image: { ...image, path: 'assets/../key.png' } }] }), /image/);
assert.throws(() => checkPng(Buffer.alloc(png.length), image), /integrity/);
await writeFile(join(content, 'v1', 'mewjong.json'), tampered);
await assert.rejects(build(content, join(directory, 'tampered-output'), now), /signature/);
await assert.rejects(readFile(join(directory, 'tampered-output', 'v1', 'mewjong.json')));
console.log('Allowlisted static build, inert app profiles and signed validation failures passed');

const modePath = join(directory, 'response-mode');
await writeFile(modePath, 'static');
let conditional = 0;
const staticServer = createServer(async (req, res) => {
  try {
    const mode = await readFile(modePath, 'utf8');
    const url = req.url;
    assert.ok(!req.headers.cookie && !url.includes('?'), 'Anonymous static request');
    if (mode === 'offline') { res.writeHead(503); res.end(); return; }
    if (mode === 'redirect') { res.writeHead(302, { Location: '/v1/ora.json' }); res.end(); return; }
    if (mode === 'delay') {
      const timer = setTimeout(() => { res.writeHead(503); res.end(); }, 10000);
      res.on('close', () => clearTimeout(timer));
      return;
    }
    if (!/^\/(?:v1\/(?:mewjong|ora|swisher)\.json|assets\/[a-f0-9]{64}\.png)$/.test(url)) {
      res.writeHead(404); res.end(); return;
    }
    const isPrimary = url === '/v1/mewjong.json';
    let bytes = await readFile(join(site, url.slice(1)));
    if (isPrimary && mode === 'tamper') bytes = tampered;
    if (isPrimary && mode === 'new') bytes = seal(revised, pem);
    if (isPrimary && mode === 'newer') bytes = seal(newer, pem);
    if (isPrimary && mode === 'equivocation') bytes = alteredSequence;
    if (isPrimary && mode === 'swap-app') bytes = await readFile(join(site, 'v1', 'ora.json'));
    const etag = '"' + digest(bytes) + '"';
    if (req.headers['if-none-match'] === etag) {
      conditional++;
      res.writeHead(304, { ETag: etag }); res.end(); return;
    }
    res.writeHead(200, { ETag: etag, 'Content-Type': url.endsWith('.json') ? 'application/json' : 'image/png', 'Content-Length': bytes.length });
    res.end(bytes);
  } catch (error) {
    console.error(error.message);
    if (!res.headersSent) res.writeHead(500);
    res.end();
  }
});
await new Promise(ok => staticServer.listen(0, '127.0.0.1', ok));
const origin = 'http://127.0.0.1:' + staticServer.address().port;
const config = join(directory, 'test-config.json');
await writeFile(config, JSON.stringify({ origin, directory, fixtures, jwk, now: new Date(now).toISOString(), context }));
try {
  if (csharp && csharp !== '-') await shell('dotnet', [csharp, config], directory);
  if (dart && dart !== '-') await shell(dart, ['run', 'bin/client_smoke.dart', config], consumer);
  if (csharp && csharp !== '-' && dart && dart !== '-') assert.equal(conditional, 2);
} finally {
  staticServer.closeAllConnections();
  await new Promise(resolve => staticServer.close(resolve));
}
