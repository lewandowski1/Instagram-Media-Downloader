// Saves the files where the settings say: in the Downloads folder (the default), in a folder that the
// user picked (Chrome, see picked.js) or named in Downloads, or wherever the browser's Save As is told
// each time. Photos and videos are downloaded straight from Instagram's own servers; a carousel, a story
// reel or a highlight one file after another, into a folder of its own (or, when the browser asks where,
// as one ZIP). MP3s, GIFs, ZIPs and the sharpest videos are made on this computer by convert.js, which
// needs a page: in Chrome an offscreen document (offscreen.html), in Firefox this script's own background
// page.
import { convert } from './convert.js';
import { allowed, dropHandle, getHandle, openPicked, putHandle, writeTo } from './picked.js';
import './settings.js';

const ext = globalThis.browser ?? globalThis.chrome;
const SETTINGS = globalThis.IMS_SETTINGS;

// The file isn't lost when the picked folder can't be used: it goes to Downloads, and the page says why.
const INSTEAD = {
  permission: (name) => `Chrome needs your OK again to save to “${name}”: click the extension's icon.`,
  gone: (name) => `The folder “${name}” wasn't found. Click the extension's icon to choose another.`,
};

// Where this download goes: { ask } for the browser's Save As, { dir } for the folder that the user
// picked, and otherwise Downloads, or the folder in it that they named. `to` says where in words.
async function destination() {
  const stored = await ext.storage.sync.get(SETTINGS.KEY).catch(() => ({}));
  const { save, folder } = SETTINGS.normalize(stored[SETTINGS.KEY]);
  if (save === 'ask') return { ask: true, prefix: '', to: [] };
  const { picked } = await ext.storage.local.get('picked').catch(() => ({}));
  if (!picked) return save === 'folder' ? { prefix: `${folder}/`, to: ['Downloads', folder] } : { prefix: '', to: ['Downloads'] };
  const { dir, problem } = await openPicked();
  return dir ? { dir, to: [picked.name] } : { prefix: '', to: ['Downloads'], note: INSTEAD[problem](picked.name) };
}

// ---------- checking what the page asks for ----------

// Only Instagram's own photo and video servers.
function instagramFile(address) {
  const url = new URL(address);
  if (url.protocol !== 'https:' || !/(^|\.)(cdninstagram\.com|fbcdn\.net)$/.test(url.hostname)) {
    throw new Error("That isn't a photo or video on Instagram.");
  }
  return url.href;
}

// A file name, in at most one folder: letters, digits, dots, dashes and underscores.
const NAME = /^(?:[\p{L}\p{N}_.-]{1,100}\/)?[\p{L}\p{N}_.-]{1,160}\.(jpg|png|webp|heic|mp4|mp3|gif)$/u;
function fileName(name, endings) {
  const text = String(name ?? '');
  const ending = text.match(NAME)?.[1];
  if (!ending || !endings.includes(ending) || text.split('/').some((part) => /^\.|\.$/.test(part))) throw new Error('Unknown file name.');
  return text;
}

const PICTURES = ['jpg', 'png', 'webp', 'heic', 'mp4'];

function readJob(job) {
  if (job?.kind === 'file') return { kind: 'file', url: instagramFile(job.url), name: fileName(job.name, PICTURES) };
  if (job?.kind === 'mp3' || job?.kind === 'gif') {
    return { kind: job.kind, url: instagramFile(job.url), name: fileName(job.name, [job.kind]), seconds: Number(job.seconds) || 0, smooth: false };
  }
  if (job?.kind === 'join') {
    return { kind: 'join', url: instagramFile(job.url), sound: job.sound == null ? null : instagramFile(job.sound), name: fileName(job.name, ['mp4']) };
  }
  if (job?.kind === 'batch' && Array.isArray(job.files) && job.files.length && job.files.length <= 200) {
    return { kind: 'batch', files: job.files.map((f) => ({ url: instagramFile(f?.url), name: fileName(f?.name, PICTURES) })) };
  }
  throw new Error('Unknown download.');
}

// ---------- downloading a file ----------

// Resolves when the file is on disk. `progress` gets 0 to 1 where the size is known. With `saveAs`, the
// browser asks where to save it first.
function download(url, filename, signal, progress, saveAs = false) {
  return new Promise((resolve, reject) => {
    let id = null;
    let timer = null;
    let seen = false;
    const end = (fn, value) => {
      clearInterval(timer);
      ext.downloads.onChanged.removeListener(changed);
      signal.removeEventListener('abort', abort);
      fn(value);
    };
    const changed = (delta) => {
      if (delta.id !== id || !delta.state) return;
      if (delta.state.current === 'complete') end(resolve);
      else if (delta.state.current === 'interrupted') {
        // Cancelled from the browser's own list, or in a Save As dialog, isn't a fault.
        if (/USER_(CANCELED|SHUTDOWN)/.test(delta.error?.current ?? '')) end(reject, cancelled());
        else end(reject, new Error(`The download failed${delta.error?.current ? ` (${delta.error.current})` : ''}.`));
      }
    };
    const abort = () => {
      if (id !== null) ext.downloads.cancel(id).catch(() => {});
      end(reject, cancelled());
    };
    if (signal.aborted) return reject(cancelled());
    signal.addEventListener('abort', abort);
    ext.downloads.onChanged.addListener(changed);
    ext.downloads.download({ url, filename, conflictAction: 'uniquify', ...(saveAs && { saveAs: true }) }).then(
      (started) => {
        id = started;
        if (signal.aborted) return ext.downloads.cancel(id).catch(() => {});
        const look = async () => {
          const [item] = await ext.downloads.search({ id });
          if (!item) {
            if (seen) end(reject, cancelled()); // cleared from the browser's list, or Save As closed
            return;
          }
          seen = true;
          if (item.state === 'complete') end(resolve); // before the listener knew its id
          else if (item.totalBytes > 0) progress?.(item.bytesReceived / item.totalBytes);
        };
        timer = setInterval(look, 300);
        look();
      },
      (err) => end(reject, /cancel/i.test(err?.message ?? '') ? cancelled() : new Error(`The download failed (${err?.message ?? err}).`)),
    );
  });
}

const cancelled = () => Object.assign(new Error('Cancelled'), { name: 'AbortError' });

// ---------- converting ----------

const jobs = new Map(); // job id -> { progress, resolve, reject }, for the offscreen document
let nextJob = 1;
let opening = null;
let closing = null;

async function openOffscreen() {
  await closing;
  const open = await ext.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'] });
  if (open.length) return;
  opening ??= ext.offscreen
    .createDocument({ url: 'offscreen.html', reasons: ['BLOBS', 'WORKERS'], justification: 'Makes MP3s and GIFs from videos, joins picture and sound, and makes ZIPs of several.' })
    .finally(() => (opening = null));
  await opening;
}

async function closeIfIdle() {
  if (jobs.size) return;
  closing ??= ext.offscreen.closeDocument().catch(() => {}).finally(() => (closing = null));
  await closing;
}

async function convertOffscreen(job, signal, progress) {
  const id = `${Date.now()}-${nextJob++}`;
  // Listed before anything is awaited, so another job that ends meanwhile keeps the document open.
  const result = new Promise((resolve, reject) => jobs.set(id, { progress, resolve, reject }));
  const abort = () => {
    ext.runtime.sendMessage({ target: 'offscreen', type: 'cancel', id }).catch(() => {});
    jobs.get(id)?.reject(cancelled());
  };
  signal.addEventListener('abort', abort);
  result.catch(() => {});
  try {
    if (signal.aborted) throw cancelled();
    await openOffscreen();
    if (signal.aborted) throw cancelled();
    await ext.runtime.sendMessage({ target: 'offscreen', type: 'start', id, job });
    return { url: await result, release: () => ext.runtime.sendMessage({ target: 'offscreen', type: 'release', id }).catch(() => {}), id };
  } catch (err) {
    jobs.delete(id);
    await closeIfIdle();
    throw err;
  } finally {
    signal.removeEventListener('abort', abort);
  }
}

async function convertHere(job, signal, progress) {
  const url = URL.createObjectURL(await convert(job, progress, signal));
  return { url, release: () => URL.revokeObjectURL(url) };
}

// ---------- saving ----------

// Puts one file where it goes. Its name can have a folder in it, which is made if it isn't there.
async function put(place, url, name, signal, progress) {
  if (!place.dir) return download(url, place.prefix + name, signal, progress, place.ask);
  const [file, folder] = name.split('/').reverse();
  const dir = folder ? await place.dir.getDirectoryHandle(folder, { create: true }) : place.dir;
  return writeTo(dir, url, file, signal, progress);
}

// Resolves with how it went, for the page: { failed, zip, to, note }.
async function save(job, signal, progress) {
  const place = await destination();
  // Chrome stops a service worker that looks idle, which writing a large file itself can.
  const awake = place.dir && setInterval(() => ext.runtime.getPlatformInfo(), 20000);
  try {
    return { to: place.to, note: place.note, ...(await saveTo(place, job, signal, progress)) };
  } finally {
    clearInterval(awake);
  }
}

async function saveTo(place, job, signal, progress) {
  if (job.kind === 'file') return void (await put(place, job.url, job.name, signal, progress));
  if (job.kind === 'batch' && place.ask) {
    // One Save As for the lot: a ZIP named after the folder they'd have gone in.
    const folder = job.files[0].name.split('/')[0];
    const files = job.files.map((f) => ({ url: f.url, name: f.name.split('/').pop() }));
    await convertAndSave(place, { kind: 'zip', files }, `${folder}.zip`, signal, progress);
    return { zip: true };
  }
  if (job.kind === 'batch') {
    let failed = 0;
    const total = job.files.length;
    for (const [i, file] of job.files.entries()) {
      progress(i / total);
      try {
        await put(place, file.url, file.name, signal, (part) => progress((i + part) / total));
      } catch (err) {
        if (err?.name === 'AbortError' || err?.full) throw err;
        failed++;
      }
    }
    if (failed === total) throw new Error('None of them could be downloaded. Reload the page and try again.');
    return { failed };
  }
  return void (await convertAndSave(place, job, job.name, signal, progress));
}

// Made on this computer first (an MP3, a GIF, a ZIP or a joined video), then saved.
async function convertAndSave(place, job, name, signal, progress) {
  const made = await (ext.offscreen ? convertOffscreen : convertHere)(job, signal, progress);
  try {
    await put(place, made.url, name, signal, null);
  } finally {
    await made.release();
    if (made.id) {
      jobs.delete(made.id);
      await closeIfIdle();
    }
  }
}

// ---------- picking a folder ----------

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// Opens a tab next to the one the user came from, so closing it brings them back there.
const openTab = (url, from) =>
  ext.tabs.create({ url, ...(from && { openerTabId: from }) }).catch(() => ext.tabs.create({ url }));

const folderPage = (from, params = {}) => ext.runtime.getURL(`folder.html?${new URLSearchParams({ ...(from && { from }), ...params })}`);

// "Change" in the panel; `again` asks for the permission of the folder in use once more.
async function chooseFolder(from, again) {
  const dir = again ? await getHandle('dir').catch(() => null) : null;
  if (dir) await putHandle('next', dir);
  await openTab(folderPage(from, dir ? { step: 2 } : {}), from);
}

// The user gave a folder in folder.html. Chrome takes a permission back as soon as the extension's last
// page closes, unless the user allowed it on every visit. So close the page, see what's left of the
// permission, and only then use the folder, or ask for the lasting permission.
async function folderGiven(tab, from, asked) {
  const spare = await openTab('about:blank', from);
  await ext.tabs.remove(tab).catch(() => {});
  await wait(600);
  const next = await getHandle('next');
  if (!(await allowed(next))) {
    await ext.tabs.update(spare.id, { url: folderPage(from, { step: 2, ...(asked && { again: 1 }) }) });
    return;
  }
  await putHandle('dir', next);
  await dropHandle('next');
  await ext.storage.local.set({ picked: { name: next.name } });
  const stored = await ext.storage.sync.get(SETTINGS.KEY).catch(() => ({}));
  const settings = SETTINGS.normalize(stored[SETTINGS.KEY]);
  if (settings.save === 'ask') await ext.storage.sync.set({ [SETTINGS.KEY]: { ...settings, save: 'downloads' } });
  if (from) await ext.tabs.update(from, { active: true }).catch(() => {});
  await ext.tabs.remove(spare.id).catch(() => {});
  // The panel again, to show the folder. The browser needs its window in front for that.
  for (let tries = 0; tries < 5; tries++) {
    await wait(200);
    if (await ext.action.openPopup().then(() => true, () => false)) return;
  }
}

ext.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes.picked && !changes.picked.newValue) dropHandle('dir').catch(() => {});
});

// ---------- messages ----------

ext.runtime.onConnect.addListener((port) => {
  if (port.name !== 'save') return;
  const control = new AbortController();
  const tell = (msg) => {
    try {
      port.postMessage(msg);
    } catch {
      // the tab is gone
    }
  };
  port.onDisconnect.addListener(() => control.abort());
  port.onMessage.addListener((msg) => {
    if (msg.type === 'cancel') return control.abort();
    if (msg.type !== 'start') return;
    Promise.resolve()
      .then(() => save(readJob(msg.job), control.signal, (part) => tell({ type: 'progress', part })))
      .then(
        (result) => tell({ type: 'done', failed: 0, zip: false, ...result }),
        (err) => tell(err?.name === 'AbortError' ? { type: 'cancelled' } : { type: 'error', message: err?.message || 'Something went wrong.' }),
      );
  });
});

ext.runtime.onMessage.addListener((msg, sender, reply) => {
  if (msg?.target === 'background') {
    const job = jobs.get(msg.id);
    if (msg.type === 'progress') job?.progress(msg.part);
    else if (msg.type === 'made') job?.resolve(msg.url);
    else if (msg.type === 'failed') job?.reject(Object.assign(new Error(msg.message), { name: msg.name }));
    return undefined;
  }
  if (msg?.type === 'sizes' && Array.isArray(msg.urls)) {
    Promise.all(msg.urls.slice(0, 24).map(sizeOf)).then(reply);
    return true;
  }
  if (msg?.type === 'choose-folder') {
    chooseFolder(Number(msg.from) || null, Boolean(msg.again)).then(() => reply({ ok: true }), (err) => reply({ error: err?.message ?? String(err) }));
    return true;
  }
  if (msg?.type === 'folder-given' && sender.tab && sender.url?.startsWith(ext.runtime.getURL('folder.html'))) {
    reply({ ok: true });
    folderGiven(sender.tab.id, Number(msg.from) || null, Boolean(msg.asked));
    return undefined;
  }
  if (msg?.type === 'folder-state') {
    openPicked().then(({ problem = null }) => reply({ problem }), () => reply({ problem: 'gone' }));
    return true;
  }
  return undefined;
});

// ---------- what the menu says about a file ----------

// { bytes, width, height } of a photo or video, from Instagram's own servers. A video's width and height
// come from the start of the file, because Instagram's pages leave them out or say what was uploaded.
const START = 65536;
async function sizeOf(address) {
  try {
    const url = instagramFile(address);
    const video = new URL(url).pathname.endsWith('.mp4');
    const res = await fetch(url, video ? { headers: { Range: `bytes=0-${START - 1}` }, credentials: 'omit' } : { method: 'HEAD', credentials: 'omit' });
    const bytes = Number(res.headers.get('content-range')?.match(/\/(\d+)$/)?.[1] ?? res.headers.get('content-length'));
    if (!res.ok || !(bytes > 0)) return null;
    return { bytes, ...(video && (await dimensionsOf(res.body).catch(() => null))) };
  } catch {
    return null;
  }
}

// A video's width and height, from its description in the MP4: moov > trak > … > stsd > avc1 (or the
// like). Only from the first part of the file, where Instagram has it.
const INSIDE = new Set(['moov', 'trak', 'mdia', 'minf', 'stbl', 'stsd']);
const PICTURE = new Set(['avc1', 'avc3', 'hvc1', 'hev1', 'vp09', 'av01']);
async function dimensionsOf(stream) {
  const start = new Uint8Array(START);
  let got = 0;
  const reader = stream.getReader();
  while (got < START) {
    const { done, value } = await reader.read();
    if (done) break;
    start.set(value.subarray(0, START - got), got);
    got += value.length;
  }
  reader.cancel().catch(() => {}); // a server that sends it all anyway
  const view = new DataView(start.buffer, 0, Math.min(got, START));
  const look = (at, end) => {
    while (at + 8 <= end) {
      const size = view.getUint32(at);
      const type = String.fromCharCode(...start.subarray(at + 4, at + 8));
      if (size < 8) return null;
      if (PICTURE.has(type)) return { width: view.getUint16(at + 32), height: view.getUint16(at + 34) };
      const found = INSIDE.has(type) && look(at + (type === 'stsd' ? 16 : 8), Math.min(at + size, end));
      if (found) return found;
      at += size;
    }
    return null;
  };
  return look(0, view.byteLength);
}
