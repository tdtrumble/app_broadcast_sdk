import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import { readFile, mkdir, writeFile, rename } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { appIds, validate } from '../protocol/contract.mjs';
import { commitRelease, imageMetadata, openLocal, preview, pushRelease, release, restore } from './release.mjs';

const here = new URL('.', import.meta.url);
const publicFiles = new Map([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/ui.mjs', ['ui.mjs', 'text/javascript; charset=utf-8']],
  ['/desktop.css', ['desktop.css', 'text/css; charset=utf-8']],
]);

async function json(req) {
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 8_388_608) throw new Error('Request exceeds 8 MiB');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

export async function listen({ root, privateKey, draftDirectory, host = '127.0.0.1' }) {
  if (host !== '127.0.0.1') throw new Error('Publisher binds IPv4 loopback only');
  const token = randomBytes(32).toString('base64url');
  const reviews = new Map();
  const published = new Map();
  const server = createServer(async (req, res) => {
    const origin = 'http://' + host + ':' + server.address().port;
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data: blob:; base-uri 'none'; frame-ancestors 'none'; form-action 'none'");
    const reply = (status, value) => {
      res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(value));
    };

    if (req.headers.host !== new URL(origin).host || (req.headers.origin && req.headers.origin !== origin)) return reply(403, { error: 'Unexpected origin' });
    try {
      const path = new URL(req.url, origin).pathname;
      if (req.method === 'GET' && publicFiles.has(path)) {
        const [file, type] = publicFiles.get(path);
        res.writeHead(200, { 'Content-Type': type });
        res.end(await readFile(new URL(file, here)));
        return;
      }
      if (req.method !== 'POST' || req.headers.authorization !== 'Bearer ' + token) return reply(403, { error: 'Open the publisher launch URL' });
      const body = await json(req);
      if (!appIds.includes(body.app)) throw new Error('Choose a supported app');
      const app = body.app;
      const draft = join(draftDirectory, app + '.json');
      let value;
      switch (path) {
        case '/open':
          value = { manifest: await openLocal(root, app), canSign: Boolean(privateKey) };
          break;
        case '/read-draft':
          value = JSON.parse(await readFile(draft, 'utf8'));
          break;
        case '/save-draft': {
          await mkdir(draftDirectory, { recursive: true });
          const temporary = draft + '.' + randomBytes(8).toString('hex');
          await writeFile(temporary, JSON.stringify({ manifest: body.manifest, images: body.images }, null, 2), { flag: 'wx' });
          await rename(temporary, draft);
          value = { saved: true };
          break;
        }
        case '/preview':
          value = preview(body.manifest, body.context, body.history);
          break;
        case '/image':
          value = imageMetadata(Buffer.from(body.bytes, 'base64'));
          break;
        case '/review': {
          if (!privateKey) throw new Error('Restart Publisher with a private key outside any Git checkout');
          const images = Object.fromEntries(Object.entries(body.images ?? {}).map(([k, b64]) => [k, Buffer.from(b64, 'base64')]));
          const input = { root, app, manifest: body.manifest, privateKey, images };
          const diff = await release(input);
          const review = randomBytes(24).toString('base64url');
          reviews.set(app, { review, input, expected: diff.expected, deadline: Date.now() + 300000 });
          value = { ...diff, review };
          break;
        }
        case '/publish': {
          const record = reviews.get(app);
          if (!record || record.review !== body.review || record.deadline < Date.now()) throw new Error('Review current changes before publishing');
          reviews.delete(app);
          const result = await release({ ...record.input, expected: record.expected, confirm: true });
          published.set(app, result.paths);
          value = { paths: result.paths, message: 'Signed release written to the local content checkout' };
          break;
        }
        case '/commit': {
          const paths = published.get(app);
          if (!paths || typeof body.message !== 'string' || !body.message.trim() || body.message.length > 200)
            throw new Error('Publish in this session and supply a commit message');
          value = { message: commitRelease(root, app, paths, body.message) };
          published.delete(app);
          break;
        }
        case '/push':
          value = { message: pushRelease(root, body.remote, body.branch, app) || 'Push completed' };
          break;
        case '/restore': {
          const restored = restore(root, body.commit, app);
          validate(restored, app);
          value = restored;
          break;
        }
        default:
          return reply(404, { error: 'Unknown publisher operation' });
      }
      reply(200, value);
    } catch (error) { reply(400, { error: error.message }); }
  });
  await new Promise((ok, fail) => {
    server.once('error', fail);
    server.listen(0, host, ok);
  });
  return { server, url: 'http://' + host + ':' + server.address().port + '/#' + token };
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [content, key, draftDirectory] = process.argv.slice(2);
  if (!content || !draftDirectory) {
    console.error('Usage: node desktop.mjs CONTENT_ROOT KEY_PATH_OR_DASH DRAFT_DIRECTORY');
    process.exitCode = 1;
  } else {
    const { url } = await listen({ root: resolve(content), privateKey: key === '-' ? undefined : resolve(key), draftDirectory: resolve(draftDirectory) });
    console.log(url);
  }
}
