import { createHash, createPrivateKey, createPublicKey, sign, verify } from 'node:crypto';

export const appIds = ['mewjong', 'ora', 'swisher'];
export const limits = { manifest: 262144, asset: 2097152, offline: 604800000 };
export const triggers = ['startup', 'firstLaunch', 'resume', 'afterUpdate', 'idle', 'sessionEnd'];
export const presentations = ['modal', 'banner', 'toast', 'fullscreen', 'inbox', 'character'];
export const frequencies = ['installation', 'session', 'daily', 'weekly', 'always', 'untilDismissed'];
export const tokenPattern = /^[a-z][a-z0-9_-]{0,63}$/;
export const assetPattern = /^assets\/(?:[a-z0-9_-]+\/)*[a-z0-9_-]+\.png$/;
const versionPattern = /^(?:0|[1-9][0-9]{0,8})(?:\.(?:0|[1-9][0-9]{0,8})){0,3}$/;
const timePattern = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/;
const owns = (obj, key) => Object.hasOwn(obj, key);
const entries = obj => Object.entries(obj ?? {});
const safeInteger = (v, min, max) => Number.isSafeInteger(v) && min <= v && v <= max;
const plain = (v, max) => typeof v === 'string' && v.length > 0 && v.length <= max;
const scalar = v => typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v)) || (typeof v === 'string' && v.length <= 1024);
const object = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const token = v => typeof v === 'string' && tokenPattern.test(v);
const version = v => typeof v === 'string' && versionPattern.test(v);
const trigger = v => triggers.includes(v) || (typeof v === 'string' && v.startsWith('event:') && token(v.slice(6)));
export const instant = v => typeof v === 'string' && timePattern.test(v) &&
  Number.isFinite(Date.parse(v)) && new Date(v).toISOString() === v && !v.startsWith('0000');
const optional = (o, k, rule) => !owns(o, k) || rule(o[k]);
const allowedLink = v => {
  if (!plain(v, 2048)) return false;
  try {
    const u = new URL(v);
    return v.startsWith('https://') && !u.username && !u.password && !/[\\\s]/u.test(v);
  } catch { return false; }
};
const expect = (value, message) => { if (!value) throw new Error(message); };
export const compareVersion = (a, b) => {
  const x = a.split('.').map(Number);
  const y = b.split('.').map(Number);
  for (let i = 0; i < 4; i++) {
    const d = (x[i] ?? 0) - (y[i] ?? 0);
    if (d) return Math.sign(d);
  }
  return 0;
};

export function validate(m, appId = m?.appId) {
  expect(object(m) && m.protocol === 1 && appIds.includes(appId) && m.appId === appId, 'Invalid protocol or app ID');
  expect(safeInteger(m.sequence, 1, 2147483647) && token(m.keyId), 'Invalid release sequence or key ID');
  expect(instant(m.issuedAt) && instant(m.expiresAt) && m.issuedAt < m.expiresAt &&
    Date.parse(m.expiresAt) - Date.parse(m.issuedAt) <= 30 * 86400000, 'Invalid release lifetime');
  expect(Array.isArray(m.announcements) && m.announcements.length <= 100, 'Expected up to 100 announcements');
  const ids = new Set();
  for (const a of m.announcements) {
    expect(object(a) && token(a.id) && !ids.has(a.id), 'Invalid or duplicate announcement ID');
    ids.add(a.id);
    const check = (ok, field) => expect(ok, a.id + ': invalid ' + field);
    check(safeInteger(a.revision, 1, 2147483647), 'revision');
    check(plain(a.title, 120) && plain(a.body, 4000), 'title or body');
    check(optional(a, 'enabled', v => typeof v === 'boolean'), 'enabled');
    check(optional(a, 'trigger', trigger), 'trigger');
    check(optional(a, 'priority', v => safeInteger(v, -1000, 1000)), 'priority');
    check(optional(a, 'presentation', token) && optional(a, 'frequency', v => frequencies.includes(v) || token(v)), 'presentation or frequency');
    check(optional(a, 'dismissal', token), 'dismissal');
    check(optional(a, 'startAt', instant) && optional(a, 'endAt', instant) &&
      (!a.startAt || !a.endAt || a.startAt < a.endAt), 'schedule');
    check(optional(a, 'platforms', v => Array.isArray(v) && v.length >= 1 && v.length <= 16 &&
      v.every(token) && new Set(v).size === v.length), 'platforms');
    check(optional(a, 'minVersion', version) && optional(a, 'maxVersion', version) &&
      (!a.minVersion || !a.maxVersion || compareVersion(a.minVersion, a.maxVersion) <= 0), 'version range');
    check(optional(a, 'image', v => object(v) && plain(v.path, 200) && assetPattern.test(v.path) &&
      typeof v.sha256 === 'string' && /^[a-f0-9]{64}$/.test(v.sha256) &&
      safeInteger(v.bytes, 45, limits.asset)), 'image');
    check(optional(a, 'action', v => object(v) && token(v.type) &&
      plain(v.target, 2048) && (v.type === 'link' ? allowedLink(v.target) :
        !['navigate', 'store'].includes(v.type) || token(v.target))), 'action');
    check(optional(a, 'conditions', v => object(v) &&
      optional(v, 'minLaunchCount', k => safeInteger(k, 0, 2147483647)) &&
      optional(v, 'minInstallDays', k => safeInteger(k, 0, 36500)) &&
      optional(v, 'features', f => object(f) && entries(f).every(([k, x]) => token(k) && scalar(x)))), 'conditions');
  }
  expect(optional(m, 'flags', v => object(v) && entries(v).every(([k, x]) => token(k) && scalar(x))), 'Invalid feature flags');
  expect(optional(m, 'latestVersion', version) && optional(m, 'recommendedVersion', version), 'Invalid release version hints');
  expect(optional(m, 'links', v => object(v) && entries(v).every(([k, x]) => token(k) && allowedLink(x))), 'Invalid support links');
  expect(optional(m, 'availability', v => ['available', 'limited', 'unavailable'].includes(v)), 'Invalid availability hint');
  return m;
}

export function decisions(m, c, history = {}, busy = new Set()) {
  const now = new Date(c.now).getTime();
  const validContext = Number.isFinite(now) && token(c.platform) && version(c.version) &&
    trigger(c.event) && plain(c.session, 128);
  const popup = a => ['modal', 'fullscreen', 'character'].includes(a.presentation ?? 'modal');
  return [...m.announcements].sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0) ||
    (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)).map(a => {
    const key = a.id + ':' + a.revision;
    const h = history[key] ?? {};
    const last = Number.isFinite(h.at) ? h.at : null;
    const p = a.presentation ?? 'modal';
    const f = a.frequency ?? 'installation';
    const conditions = a.conditions ?? {};
    let reason = null;
    if (!validContext) reason = 'context';
    else if (now < Date.parse(m.issuedAt) || now >= Date.parse(m.expiresAt)) reason = 'release-window';
    else if (a.enabled === false) reason = 'disabled';
    else if ((a.trigger ?? 'startup') !== c.event) reason = 'trigger';
    else if ((a.startAt && now < Date.parse(a.startAt)) || (a.endAt && now >= Date.parse(a.endAt))) reason = 'schedule';
    else if (a.platforms && !a.platforms.includes(c.platform)) reason = 'platform';
    else if ((a.minVersion && compareVersion(c.version, a.minVersion) < 0) ||
      (a.maxVersion && compareVersion(c.version, a.maxVersion) > 0)) reason = 'version';
    else if (!presentations.includes(p) || !c.presentations?.includes(p) || !frequencies.includes(f) ||
      !['revision', 'none'].includes(a.dismissal ?? 'revision') ||
      (f === 'untilDismissed' && a.dismissal === 'none') ||
      (a.action && (!['navigate', 'store', 'link'].includes(a.action.type) ||
        !c.actions?.includes(a.action.type)))) reason = 'unsupported';
    else if (Object.keys(conditions).some(k => !['minLaunchCount', 'minInstallDays', 'features'].includes(k)) ||
      (owns(conditions, 'minLaunchCount') && !(Number.isSafeInteger(c.launchCount) && c.launchCount >= conditions.minLaunchCount)) ||
      (owns(conditions, 'minInstallDays') && !(instant(c.installedAt) && now - Date.parse(c.installedAt) >= conditions.minInstallDays * 86400000)) ||
      entries(conditions.features).some(([k, v]) => !c.features || !owns(c.features, k) || c.features[k] !== v)) reason = 'conditions';
    else if (busy.has(key) || busy.has("id:" + a.id)) reason = 'claimed';
    else if (h.dismissed) reason = 'dismissed';
    else if (c.event === 'startup' && popup(a) &&
      (history.$startup === c.session || history["$startup:" + c.session] === true || busy.has('$startup'))) reason = 'startup-cap';
    else if ((f === 'installation' && last !== null) ||
      (f === 'session' && h.session === c.session) ||
      (f === 'daily' && last !== null && now - last < 86400000) ||
      (f === 'weekly' && last !== null && now - last < 604800000)) reason = 'frequency';
    return { id: a.id, revision: a.revision, reason, announcement: a };
  });
}

export const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
export const parseJson = bytes => JSON.parse(utf8.decode(bytes));
const fromBase64 = v => {
  expect(typeof v === 'string' && /^[A-Za-z0-9_-]+$/.test(v), 'Invalid base64url');
  const bytes = Buffer.from(v, 'base64url');
  expect(bytes.toString('base64url') === v, 'Noncanonical base64url');
  return bytes;
};
const checkedKey = key => {
  expect(key.asymmetricKeyType === 'rsa' && key.asymmetricKeyDetails.modulusLength === 3072 &&
    key.asymmetricKeyDetails.publicExponent === 65537n, 'Expected RSA-3072 public exponent 65537');
  return key;
};
export function seal(manifest, privatePem) {
  validate(manifest);
  const payload = Buffer.from(JSON.stringify(manifest));
  const signature = sign('sha256', payload, checkedKey(createPrivateKey(privatePem)));
  const result = Buffer.from(JSON.stringify({
    payload: payload.toString('base64url'), signature: signature.toString('base64url'),
  }) + '\n');
  expect(result.length <= limits.manifest, 'Release exceeds wire byte limit');
  return result;
}
export function openRelease(bytes, appId, keys, now = Date.now()) {
  expect(bytes.length <= limits.manifest, 'Release exceeds wire byte limit');
  const envelope = parseJson(bytes);
  expect(object(envelope), 'Invalid envelope');
  const payload = fromBase64(envelope.payload);
  const signature = fromBase64(envelope.signature);
  const m = parseJson(payload);
  expect(object(m) && token(m.keyId) && object(keys[appId]) && owns(keys[appId], m.keyId), 'Untrusted signing key');
  const key = checkedKey(createPublicKey({ key: keys[appId][m.keyId], format: 'jwk' }));
  expect(signature.length === 384 && verify('sha256', payload, key, signature), 'Bad signature');
  validate(m, appId);
  expect(now >= Date.parse(m.issuedAt) && now < Date.parse(m.expiresAt), 'Release outside validity window');
  return { manifest: m, hash: digest(payload) };
}
export function checkPng(bytes, image) {
  expect(bytes.length === image.bytes && bytes.length <= limits.asset && digest(bytes) === image.sha256, 'Image integrity check failed');
  expect(bytes.length >= 45 && bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')) &&
    bytes.readUInt32BE(8) === 13 && bytes.toString('ascii', 12, 16) === 'IHDR', 'Expected PNG header');
  const width = bytes.readUInt32BE(16);
  const height = bytes.readUInt32BE(20);
  expect(width > 0 && height > 0 && width <= 2048 && height <= 2048 && width * height <= 2097152, 'Unsafe PNG dimensions');
  return bytes;
}
