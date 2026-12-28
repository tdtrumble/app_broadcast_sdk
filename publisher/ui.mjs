const $ = id => document.getElementById(id);
const token = location.hash.slice(1) || sessionStorage.getItem('publisher-token');
if (location.hash) {
  sessionStorage.setItem('publisher-token', token);
  history.replaceState(null, '', '/');
}

const releaseFields = [['keyId', 'Key ID'], ['sequence', 'Sequence', 'number'], ['issuedAt', 'Issued at (UTC)'], ['expiresAt', 'Expires at (UTC)']];
const noticeFields = [
  ['id', 'Announcement ID'], ['revision', 'Revision', 'number'], ['title', 'Title'], ['enabled', 'Enabled', 'checkbox'],
  ['trigger', 'Trigger or event:name'], ['presentation', 'Presentation', ['modal', 'banner', 'toast', 'fullscreen', 'inbox', 'character']],
  ['frequency', 'Frequency', ['installation', 'session', 'daily', 'weekly', 'always', 'untilDismissed']],
  ['dismissal', 'Dismissal', ['revision', 'none']], ['priority', 'Priority', 'number'], ['platforms', 'Platforms, comma-separated'],
  ['startAt', 'Starts (UTC)'], ['endAt', 'Ends (UTC)'], ['minVersion', 'Minimum version'], ['maxVersion', 'Maximum version'],
];
const simulationFields = [
  ['now', 'Time (UTC)'], ['platform', 'Platform'], ['version', 'App version'], ['event', 'Event'], ['session', 'Session'],
  ['launchCount', 'Launch count', 'number'], ['installedAt', 'Installed at (UTC)'], ['features', 'Local features (JSON)'],
  ['presentations', 'Presentation capabilities'], ['actions', 'Action capabilities'],
];
let manifest;
let images = {};
let selected = -1;
let activeApp;
let review;
let publishedApp;

function fields(container, prefix, definitions) {
  for (const [id, title, kind = 'text'] of definitions) {
    const label = document.createElement('label');
    const input = document.createElement('input');
    label.append(title, input);
    input.id = prefix + id;
    if (Array.isArray(kind)) {
      const list = document.createElement('datalist');
      list.id = prefix + id + '-suggestions';
      list.append(...kind.map(value => new Option(value, value)));
      input.setAttribute('list', list.id);
      label.append(list);
    } else input.type = kind;
    $(container).append(label);
  }
}
fields('release-fields', 'r-', releaseFields);
fields('notice-fields', 'n-', noticeFields);
fields('simulation-fields', 's-', simulationFields);
const set = (prefix, id, v) => {
  const input = $(prefix + id);
  if (input.type === 'checkbox') input.checked = v !== false;
  else input.value = Array.isArray(v) ? v.join(', ') : v ?? '';
};
const read = (prefix, id) => {
  const input = $(prefix + id);
  return input.type === 'checkbox' ? input.checked : input.value === '' ? undefined :
    input.type === 'number' ? input.valueAsNumber : input.value;
};
const list = v => v?.split(',').map(s => s.trim()).filter(Boolean);
const stringify = obj => JSON.stringify(obj, null, 2);
const remainder = (object, keys) => Object.fromEntries(Object.entries(object).filter(([k]) => !keys.includes(k)));
const say = value => { $('status').textContent = value; };
const setReview = v => {
  review = v;
  $('publish').disabled = !review;
};
const api = async (name, values = {}) => {
  const res = await fetch('/' + name, {
    method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: JSON.stringify({ app: $('app').value, ...values }),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error);
  return data;
};

function captureNotice() {
  if (selected < 0) return;
  const updated = JSON.parse($('extra').value || '{}');
  if (!updated || typeof updated !== 'object' || Array.isArray(updated)) throw new Error('Additional settings must be a JSON object');
  for (const [id] of noticeFields) {
    const value = read('n-', id);
    updated[id] = id === 'platforms' ? list(value) : value;
  }
  updated.body = $('body').value;
  manifest.announcements[selected] = updated;
}

function capture() {
  if (!manifest || activeApp !== $('app').value) throw new Error('Open content for the selected app');
  captureNotice();
  const metadata = JSON.parse($('metadata').value || '{}');
  if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) throw new Error('Release metadata must be a JSON object');
  return { ...metadata, protocol: 1, appId: activeApp,
    ...Object.fromEntries(releaseFields.map(([id]) => [id, read('r-', id)])), announcements: manifest.announcements };
}

function showNotice(index) {
  selected = index;
  $('announcements').replaceChildren(...manifest.announcements.map((a, i) => new Option(a.id || 'Untitled', String(i))));
  $('announcements').value = String(index);
  $('details').disabled = index < 0;
  const a = manifest.announcements[index] ?? {};
  for (const [id] of noticeFields) set('n-', id, a[id]);
  $('body').value = a.body ?? '';
  $('extra').value = stringify(remainder(a, [...noticeFields.map(([id]) => id), 'body']));
  const data = a.image && images[a.image.path];
  const thumbnail = $('thumbnail');
  thumbnail.hidden = !data;
  if (data) thumbnail.src = 'data:image/png;base64,' + data;
  else thumbnail.removeAttribute('src');
}

function load(value, pendingImages = {}) {
  manifest = value;
  images = pendingImages;
  activeApp = $('app').value;
  $('commit').disabled = publishedApp !== activeApp;
  for (const [id] of releaseFields) set('r-', id, manifest[id]);
  $('metadata').value = stringify(remainder(manifest, [...releaseFields.map(([id]) => id), 'protocol', 'appId', 'announcements']));
  showNotice(manifest.announcements.length ? 0 : -1);
  setReview(null);
  $('diff').hidden = true;
  $('results').replaceChildren();
}

function bind(id, callback, type = 'click') {
  $(id).addEventListener(type, async () => {
    try { await callback(); }
    catch (error) { say(error.message); }
  });
}
function edit(callback) {
  manifest = capture();
  setReview(null);
  callback();
}
function newId() {
  return 'notice-' + crypto.randomUUID().slice(0, 8);
}
function startNext(value, priorSequence) {
  const now = Date.now();
  value.sequence = priorSequence + 1;
  value.issuedAt = new Date(now).toISOString();
  value.expiresAt = new Date(now + 14 * 86400000).toISOString();
  return value;
}

bind('app', () => {
  setReview(null);
  $('commit').disabled = publishedApp !== $('app').value;
  $('diff').hidden = true;
  say('Open local content for ' + $('app').value);
}, 'change');
bind('open', async () => {
  const { manifest: value, canSign } = await api('open');
  load(startNext(value, value.keyId === 'unprovisioned' ? 0 : value.sequence));
  say(canSign ? 'Opened content for editing' : 'Opened content for editing. A private key is required to sign.');
});
bind('read-draft', async () => {
  const draft = await api('read-draft');
  load(draft.manifest, draft.images);
  say('Draft opened');
});
bind('save-draft', async () => { await api('save-draft', { manifest: capture(), images }); say('Draft saved'); });
bind('announcements', () => {
  const index = Number($('announcements').value);
  captureNotice();
  showNotice(index);
}, 'change');
bind('create', () => edit(() => {
  manifest.announcements.push({ id: newId(), revision: 1, enabled: false, title: '', body: '' });
  showNotice(manifest.announcements.length - 1);
}));
bind('duplicate', () => edit(() => {
  if (selected < 0) return;
  manifest.announcements.push({ ...structuredClone(manifest.announcements[selected]), id: newId(), revision: 1, enabled: false });
  showNotice(manifest.announcements.length - 1);
}));
bind('disable', () => edit(() => {
  if (selected < 0) return;
  manifest.announcements[selected].enabled = false;
  showNotice(selected);
}));
bind('delete', () => edit(() => {
  if (selected < 0 || !confirm('Remove this announcement from the draft?')) return;
  manifest.announcements.splice(selected, 1);
  showNotice(Math.min(selected, manifest.announcements.length - 1));
}));
bind('image', async () => {
  const file = $('image').files[0];
  if (selected < 0 || !file) return;
  if (file.size > 2097152) throw new Error('PNG exceeds 2 MiB');
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  const base64 = btoa(binary);
  const image = await api('image', { bytes: base64 });
  edit(() => {
    images[image.path] = base64;
    manifest.announcements[selected].image = image;
    showNotice(selected);
  });
}, 'change');
bind('remove-image', () => edit(() => {
  if (selected < 0) return;
  delete manifest.announcements[selected].image;
  showNotice(selected);
}));
bind('preview', async () => {
  const context = Object.fromEntries(simulationFields.map(([id]) => [id, read('s-', id)]));
  context.features = JSON.parse(context.features || '{}');
  context.presentations = list(context.presentations) ?? [];
  context.actions = list(context.actions) ?? [];
  const decisions = await api('preview', { manifest: capture(), context, history: JSON.parse($('history').value || '{}') });
  $('results').replaceChildren(...decisions.map(({ reason, announcement: a }) => {
    const article = document.createElement('article');
    const label = document.createElement('strong');
    const body = document.createElement('p');
    const action = document.createElement('p');
    label.textContent = a.title + ' · ' + (reason ?? 'eligible') + ' · ' + (a.presentation ?? 'modal');
    body.textContent = a.body;
    if (a.action) action.textContent = a.action.type + ' · ' + a.action.target;
    article.append(label, body);
    if (a.action) article.append(action);
    return article;
  }));
  say(decisions.length ? 'Evaluated ' + decisions.length + ' announcements' : 'Valid manifest with no announcements');
});
bind('review', async () => {
  setReview(null);
  const diff = await api('review', { manifest: capture(), images });
  const previous = diff.previous ?? {};
  const changed = [...new Set([...Object.keys(previous), ...Object.keys(diff.proposed)])]
    .filter(k => JSON.stringify(previous[k]) !== JSON.stringify(diff.proposed[k]));
  $('diff').textContent = diff.paths.join('\n') + '\n\n' + changed.map(k =>
    k + '\n− ' + (stringify(previous[k]) ?? '(absent)') + '\n+ ' + (stringify(diff.proposed[k]) ?? '(absent)')).join('\n\n');
  $('diff').hidden = false;
  setReview(diff.review);
  say('Review the differences before writing the release');
});
bind('publish', async () => {
  if (!review || !confirm('Write this reviewed release to the local content checkout?')) return;
  const result = await api('publish', { review });
  setReview(null);
  publishedApp = activeApp;
  $('commit').disabled = false;
  say(result.message);
});
bind('commit', async () => {
  if (!confirm('Commit the reviewed release paths locally?')) return;
  const result = await api('commit', { message: $('message').value });
  publishedApp = undefined;
  $('commit').disabled = true;
  say(result.message);
});
bind('push', async () => {
  if (!confirm('Push outgoing release commits for the selected app to the configured remote?')) return;
  say((await api('push', { remote: $('remote').value, branch: $('branch').value })).message);
});
bind('restore', async () => {
  const prior = await api('restore', { commit: $('revision-source').value });
  const current = (await api('open')).manifest;
  prior.keyId = current.keyId;
  load(startNext(prior, current.sequence));
  say('Prior content loaded as a new release. Review schedules and revision history.');
});
document.addEventListener('input', e => {
  if (e.target.closest('#release-fields, #details, #metadata')) setReview(null);
});

for (const [id, value] of Object.entries({
  now: new Date().toISOString(), platform: 'windows', version: '1.0.0', event: 'startup',
  session: 'preview', features: '{}', presentations: 'modal, banner, toast, fullscreen, inbox, character',
  actions: 'navigate, store, link',
})) set('s-', id, value);
$('open').click();
