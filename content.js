// Adds a download button to Instagram's photos and videos: posts (a single photo or video, or a
// carousel), reels, stories, highlights and profile pictures. It sits in a corner of the photo or video,
// over it, so it takes no room in Instagram's own layout, and shows while the pointer is there. Clicking
// it offers what can be saved; background.js does the saving.
//
// What's on the page comes from the JSON Instagram loads (see page.js), matched to the page by the
// files' names and by the posts' addresses, so it works the same in every language Instagram speaks.
(() => {
  'use strict';
  const ext = globalThis.browser ?? globalThis.chrome;
  const SETTINGS = globalThis.IMS_SETTINGS; // from settings.js
  const NAME = 'Instagram Media Downloader';
  const MP3_KBPS = 192; // keep in step with encode-worker.js
  const GIF_SECONDS = 30; // keep in step with convert.js
  const TAG = 'igMediaSaver';

  // ---------- settings: where the button sits, and whether it waits for the pointer ----------

  let settings = SETTINGS.normalize(null);
  function applySettings(saved) {
    settings = SETTINGS.normalize(saved);
    const { corner, show } = settings;
    document.documentElement.dataset.imsCorner = corner;
    document.documentElement.dataset.imsShow = show;
  }
  applySettings(null);

  // Focus only shows the button when it came from the keyboard.
  addEventListener('keydown', (e) => {
    if (e.key === 'Tab') document.documentElement.dataset.imsKeyboard = '';
  }, true);
  addEventListener('pointerdown', () => delete document.documentElement.dataset.imsKeyboard, true);
  ext.storage.sync.get(SETTINGS.KEY).then((stored) => applySettings(stored[SETTINGS.KEY]), () => {});
  ext.storage.onChanged.addListener((changes, area) => {
    if (area === 'sync' && changes[SETTINGS.KEY]) applySettings(changes[SETTINGS.KEY].newValue);
  });

  // ---------- what Instagram has loaded ----------

  const media = new Map(); // pk -> { pk, code, user, taken, carousel, story, items }
  const byCode = new Map(); // shortcode -> pk
  const byFile = new Map(); // a photo's or video's file name -> { pk, index }
  const byItem = new Map(); // a carousel's or story's own photo or video pk -> { pk, index }
  const reels = new Map(); // "123" (someone's stories) or "highlight:123" -> { id, user, title, items, count }
  const users = new Map(); // username -> { username, pk, picture }
  const highlights = new Map(); // "highlight:123" -> { id, title, count, cover, owner }
  const byCover = new Map(); // a highlight cover's file name -> highlight id
  const MAX = 4000;

  const isPk = (v) => /^\d{1,25}$/.test(String(v ?? ''));
  const isName = (v) => /^[A-Za-z0-9._]{1,30}$/.test(String(v ?? ''));

  function isCdn(url) {
    try {
      const { protocol, hostname } = new URL(url);
      return protocol === 'https:' && /(^|\.)(cdninstagram\.com|fbcdn\.net)$/.test(hostname);
    } catch {
      return false;
    }
  }

  // Instagram names each photo's file once and serves every size of it under that name.
  function fileOf(url) {
    try {
      const name = new URL(url, location.href).pathname.split('/').pop();
      return name.match(/^([\w-]{8,})\.(?:jpe?g|webp|heic|png|mp4)$/i)?.[1] ?? null;
    } catch {
      return null;
    }
  }

  // Some addresses carry the photo's own pk, base64-encoded, as ig_cache_key.
  function pkOfAddress(url) {
    try {
      const key = new URL(url, location.href).searchParams.get('ig_cache_key');
      const pk = key && atob(decodeURIComponent(key).split('.')[0]);
      return isPk(pk) ? pk : null;
    } catch {
      return null;
    }
  }

  const trim = (map) => {
    while (map.size > MAX) map.delete(map.keys().next().value);
  };

  function cleanSizes(list) {
    return (Array.isArray(list) ? list : [])
      .filter((v) => v && isCdn(v.url))
      .map((v) => ({ url: String(v.url), width: Number(v.width) || 0, height: Number(v.height) || 0 }));
  }

  function cleanItem(it) {
    const images = cleanSizes(it?.images);
    const videos = cleanSizes(it?.videos);
    if (!images.length && !videos.length) return null;
    const [sharp] = cleanSizes([it.sharp]);
    return {
      pk: isPk(it.pk) ? String(it.pk) : null,
      kind: it.kind === 'video' && videos.length ? 'video' : 'photo',
      images,
      videos,
      // The sharpest picture, with its sound apart (see page.js).
      sharp: sharp && (it.sharp.sound === null || isCdn(it.sharp.sound)) ? { ...sharp, sound: it.sharp.sound, codec: String(it.sharp.codec).slice(0, 4) } : null,
      seconds: Number(it.seconds) || 0,
      audio: it.audio !== false,
    };
  }

  function mergeSizes(item, other) {
    if (!other || (item.pk && other.pk && item.pk !== other.pk)) return;
    for (const key of ['images', 'videos']) {
      const seen = new Set(item[key].map((v) => v.url));
      for (const v of other[key]) if (!seen.has(v.url)) item[key].push(v);
      item[key].sort((a, b) => b.width * b.height - a.width * a.height);
    }
    item.sharp ??= other.sharp;
    if (item.videos.length) item.kind = 'video';
  }

  function remember(data) {
    for (const raw of Array.isArray(data.media) ? data.media : []) {
      if (!isPk(raw?.pk)) continue;
      const items = (Array.isArray(raw.items) ? raw.items : []).map(cleanItem).filter(Boolean);
      if (!items.length) continue;
      const known = media.get(raw.pk);
      if (known && known.items.length > items.length) continue; // a preview of what's already here whole
      // The same photos again: keep every size either copy has.
      if (known && known.items.length === items.length) items.forEach((it, i) => mergeSizes(it, known.items[i]));
      const m = {
        pk: String(raw.pk),
        code: /^[A-Za-z0-9_-]{5,60}$/.test(raw.code ?? '') ? raw.code : known?.code ?? null,
        user: isName(raw.user?.username) ? { username: raw.user.username, pk: isPk(raw.user.pk) ? String(raw.user.pk) : null } : known?.user ?? null,
        taken: Number(raw.taken) || 0,
        carousel: Boolean(raw.carousel),
        story: Boolean(raw.story || known?.story),
        items,
      };
      media.delete(m.pk); // so it counts as recent
      media.set(m.pk, m);
      if (m.code) byCode.set(m.code, m.pk);
      m.items.forEach((it, index) => {
        for (const v of [...it.images, ...it.videos]) {
          const file = fileOf(v.url);
          if (file) byFile.set(file, { pk: m.pk, index });
        }
        if (it.pk && it.pk !== m.pk) byItem.set(it.pk, { pk: m.pk, index });
      });
    }
    for (const r of Array.isArray(data.reels) ? data.reels : []) {
      if (!/^(\d{1,25}|highlight:\d{1,25})$/.test(r?.id ?? '') || !Array.isArray(r.items)) continue;
      const items = r.items.filter(isPk).map(String);
      if (!items.length) continue;
      const known = reels.get(r.id);
      if (known && known.items.length > items.length) continue;
      reels.set(r.id, {
        id: r.id,
        user: isName(r.user?.username) ? { username: r.user.username, pk: isPk(r.user.pk) ? String(r.user.pk) : null } : known?.user ?? null,
        title: String(r.title ?? known?.title ?? '').slice(0, 80),
        items,
        count: Number(r.count) || items.length,
      });
    }
    for (const u of Array.isArray(data.users) ? data.users : []) {
      if (!isName(u?.username)) continue;
      const known = users.get(u.username);
      const picture = u.picture && isCdn(u.picture.url) ? { url: String(u.picture.url), width: Number(u.picture.width) || 0, height: Number(u.picture.height) || 0 } : null;
      const better = picture && (!known?.picture || picture.width > known.picture.width);
      users.set(u.username, {
        username: u.username,
        pk: isPk(u.pk) ? String(u.pk) : known?.pk ?? null,
        picture: better ? picture : known?.picture ?? null,
      });
    }
    for (const h of Array.isArray(data.highlights) ? data.highlights : []) {
      if (!/^highlight:\d{1,25}$/.test(h?.id ?? '')) continue;
      const known = highlights.get(h.id);
      const cover = h.cover && isCdn(h.cover) ? String(h.cover) : known?.cover ?? null;
      highlights.set(h.id, {
        id: h.id,
        title: String(h.title ?? known?.title ?? '').slice(0, 80),
        count: Number(h.count) || known?.count || null,
        cover,
        owner: isName(h.owner) ? h.owner : known?.owner ?? null,
      });
      const file = cover && fileOf(cover);
      if (file) byCover.set(file, h.id);
    }
    for (const map of [media, byCode, byFile, byItem, reels, users, highlights, byCover]) trim(map);
  }

  // ---------- talking to page.js ----------

  let asked = 0;
  const waiting = new Map(); // request id -> resolve
  window.addEventListener('message', (e) => {
    if (e.source !== window || e.origin !== location.origin) return;
    const kind = e.data?.[TAG];
    if (kind === 'data') {
      remember(e.data);
      schedule();
    } else if (kind === 'answer') {
      waiting.get(e.data.id)?.(e.data);
    }
  });

  // Asks Instagram, through page.js, once per thing (again only after a failure).
  const asking = new Map();
  const answers = []; // "reel 200", "media 404" …, the last few, for the toolbar panel's details
  function askPage(what, value) {
    const key = `${what}:${value}`;
    if (!asking.has(key)) {
      const answer = new Promise((resolve) => {
        const id = `${Date.now()}-${++asked}`;
        const timer = setTimeout(() => done({ ok: false, status: 0 }), 15000);
        function done(reply) {
          clearTimeout(timer);
          waiting.delete(id);
          resolve(reply);
        }
        waiting.set(id, done);
        window.postMessage({ [TAG]: 'ask', id, what, value }, location.origin);
      });
      answer.then((reply) => {
        answers.push(`${what} ${reply.status || 'no answer'}`);
        if (answers.length > 12) answers.shift();
        if (!reply.ok) asking.delete(key);
      });
      asking.set(key, answer);
    }
    return asking.get(key);
  }

  // A post's pk from its shortcode (the shortcode is the pk in base 64).
  const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  function pkOfCode(code) {
    let n = 0n;
    for (const ch of code.slice(0, 11)) {
      const at = ALPHABET.indexOf(ch);
      if (at < 0) return null;
      n = n * 64n + BigInt(at);
    }
    return n > 0n ? n.toString() : null;
  }

  // A message to background.js. In a copy cut off from the extension (after an update, until the
  // page is reloaded) sending throws at once; that becomes a rejected promise, never a hang.
  const ask = (message) => Promise.resolve().then(() => ext.runtime.sendMessage(message));
  const cutOff = () => !ext.runtime?.id;

  // ---------- where we are ----------

  const POST_PATH = /^\/(?:[A-Za-z0-9._]{1,30}\/)?(?:p|reel|reels|tv)\/([A-Za-z0-9_-]{5,60})(?:\/|$)/;
  const NOT_PROFILES = new Set([
    'explore', 'reels', 'direct', 'accounts', 'stories', 'p', 'reel', 'tv', 'about', 'legal', 'developer', 'emails',
    'challenge', 'web', 'api', 'graphql', 'ar', 'threads', 'topics', 'directory', 'session', 'oauth', 'privacy',
    'terms', 'lite', 'locations', 'your_activity', 'notifications', 'create', 'nametag', 'invites', 'press', 'meta',
  ]);

  function where() {
    const path = location.pathname;
    let m;
    if ((m = path.match(/^\/stories\/highlights\/(\d{1,25})(?:\/|$)/))) return { kind: 'highlight', id: `highlight:${m[1]}` };
    if ((m = path.match(/^\/stories\/([A-Za-z0-9._]{1,30})(?:\/(\d{1,25}))?(?:\/|$)/))) return { kind: 'story', username: m[1], pk: m[2] ?? null };
    if ((m = path.match(POST_PATH))) return { kind: /^\/reels\//.test(path) ? 'reels' : 'post', code: m[1] };
    if (/^\/reels\/?$/.test(path)) return { kind: 'reels', code: null };
    if ((m = path.match(/^\/([A-Za-z0-9._]{1,30})\/?(?:(?:tagged|reels|saved)\/?)?$/)) && !NOT_PROFILES.has(m[1].toLowerCase())) {
      return { kind: 'profile', username: m[1] };
    }
    return { kind: path === '/' ? 'feed' : 'other' };
  }

  function codeOfLink(a) {
    try {
      const url = new URL(a.getAttribute('href'), location.href);
      return url.hostname === location.hostname ? url.pathname.match(POST_PATH)?.[1] ?? null : null;
    } catch {
      return null;
    }
  }

  // The addresses a photo or video element shows (or will show), largest first where it says.
  function addressesOf(node) {
    if (!node) return [];
    const list = [];
    if (node.tagName === 'IMG') {
      list.push(node.currentSrc, node.src);
      for (const part of (node.getAttribute('srcset') ?? '').split(',')) list.push(part.trim().split(/\s+/)[0]);
    } else if (node.tagName === 'VIDEO') {
      list.push(node.currentSrc, node.src, node.poster);
      for (const source of node.querySelectorAll('source')) list.push(source.src);
    }
    return list.filter((u) => u && !u.startsWith('blob:') && !u.startsWith('data:'));
  }

  // What Instagram's JSON says this element shows: { pk, index } of its post or story.
  function lookUpElement(node) {
    for (const url of addressesOf(node)) {
      const hit = byFile.get(fileOf(url));
      if (hit) return hit;
      const pk = pkOfAddress(url);
      if (pk && byItem.has(pk)) return byItem.get(pk);
      if (pk && media.has(pk)) return { pk, index: 0 };
    }
    return null;
  }

  // ---------- the buttons ----------

  const svg = (d, cls) => {
    const node = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    node.setAttribute('viewBox', '0 0 24 24');
    node.setAttribute('aria-hidden', 'true');
    node.setAttribute('class', cls);
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', d);
    node.append(path);
    return node;
  };
  const ICONS = {
    save: 'M12 3.5v11.2M7.4 10.3l4.6 4.6 4.6-4.6M4 15.8v2.7A2 2 0 0 0 6 20.5h12a2 2 0 0 0 2-2v-2.7',
    done: 'M4.5 12.8l5 5 10-11',
    stop: 'M8 8h8v8H8z',
    photo: 'M4.5 4h15A1.5 1.5 0 0 1 21 5.5v13a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 18.5v-13A1.5 1.5 0 0 1 4.5 4zM3 16l5-5 4 4 3-3 6 6M15.5 9a1.5 1.5 0 1 0 0-.01',
    film: 'M4.5 5h15A1.5 1.5 0 0 1 21 6.5v11a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 17.5v-11A1.5 1.5 0 0 1 4.5 5zM10 9l5 3-5 3z',
    loop: 'M4 11V9.5A3.5 3.5 0 0 1 7.5 6H20m0 0-3-3m3 3-3 3M20 13v1.5a3.5 3.5 0 0 1-3.5 3.5H4m0 0 3 3m-3-3 3-3',
    note: 'M9 18V6l11-2v12M9 18a2.8 2.8 0 1 1-5.6 0A2.8 2.8 0 0 1 9 18zm11-2a2.8 2.8 0 1 1-5.6 0A2.8 2.8 0 0 1 20 16z',
    stack: 'M7 7.5V5.5A1.5 1.5 0 0 1 8.5 4h10A1.5 1.5 0 0 1 20 5.5v10a1.5 1.5 0 0 1-1.5 1.5h-2M4.5 8h10A1.5 1.5 0 0 1 16 9.5v9a1.5 1.5 0 0 1-1.5 1.5h-10A1.5 1.5 0 0 1 3 18.5v-9A1.5 1.5 0 0 1 4.5 8z',
    person: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4.5 20.5a7.5 7.5 0 0 1 15 0',
  };

  function el(tag, cls, text) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text != null) node.textContent = text;
    return node;
  }

  const entries = new Map(); // host element -> entry
  // entry: { kind: 'post' | 'story' | 'avatar' | 'highlight', host, media, slot, button, busy, cancel, ... }

  // The box a photo or video is drawn in: its ancestors of the same size, up to the first that's bigger.
  // (Its parent at least, which may be bigger: then the button is placed by the photo's own outline.)
  function frameOf(node, stopAt) {
    const own = node.getBoundingClientRect();
    let frame = node.parentElement;
    for (let e = node.parentElement; e && e !== document.body && e !== stopAt; e = e.parentElement) {
      const r = e.getBoundingClientRect();
      if (Math.abs(r.width - own.width) > 3 || Math.abs(r.height - own.height) > 3) break;
      if (e.tagName === 'ARTICLE' || e.tagName === 'MAIN' || e.getAttribute('role') === 'dialog') break;
      frame = e;
    }
    return frame;
  }

  const PLAIN_TAGS = new Set(['IMG', 'VIDEO', 'PICTURE', 'CANVAS', 'svg', 'SVG', 'BR', 'INPUT', 'TEXTAREA']);

  // A button in `host` (or, with `floating`, over the page, outside Instagram's own elements), for the
  // photo or video `node`. `key` is what it's kept by: the frame, or the photo itself when floating.
  function ensure(key, host, kind, node, extra = {}) {
    if (!host || PLAIN_TAGS.has(host.tagName)) return null;
    let entry = entries.get(key);
    if (entry && entry.kind !== kind) {
      if (entry.busy) return entry;
      entry.slot.remove();
      entries.delete(key);
      entry = null;
    }
    if (!entry) {
      entry = makeButton(kind, host);
      entry.key = key;
      entries.set(key, entry);
    }
    entry.media = node;
    Object.assign(entry, extra);
    if (entry.slot.parentElement !== host) {
      if (!entry.floating && getComputedStyle(host).position === 'static') host.classList.add('ims-host');
      host.append(entry.slot);
    }
    entry.slot.classList.toggle('ims-floating', Boolean(entry.floating));
    position(entry);
    return entry;
  }

  // Where the button goes: the corner of the photo or video itself, wherever that is in its box.
  function position(entry) {
    const m = entry.media?.getBoundingClientRect();
    if (!m?.width) return;
    const { style } = entry.slot;
    if (entry.floating) {
      // A badge on the circle's bottom right, kept in step with it as the page scrolls.
      style.left = `${Math.round(m.right - 24)}px`;
      style.top = `${Math.round(m.bottom - 24)}px`;
      return;
    }
    const h = entry.host.getBoundingClientRect();
    const px = (v) => `${Math.round(v)}px`;
    style.setProperty('--ims-dt', px(m.top - h.top + overlaid(entry, m)));
    style.setProperty('--ims-dl', px(m.left - h.left));
    style.setProperty('--ims-dr', px(h.right - m.right));
    style.setProperty('--ims-db', px(h.bottom - m.bottom));
  }

  // How far down a strip of Instagram's own links and buttons laid over the top of the photo or video
  // (a post's header: avatar, name, Follow) reaches, where the button would go: it goes below that.
  function overlaid(entry, m) {
    if (entry.kind !== 'post' || !document.documentElement.dataset.imsCorner?.startsWith('top')) return 0;
    const right = document.documentElement.dataset.imsCorner.endsWith('right');
    const x = right ? m.right - 25 : m.left + 25;
    for (const e of document.elementsFromPoint(x, m.top + 25)) {
      if (e.closest('.ims-ui, .ims-slot') || e === entry.media) continue;
      const control = e.closest('a[href], button, [role="button"], [role="link"]');
      if (!control || control.contains(entry.media) || !entry.host.closest('article, main, [role="dialog"]')?.contains(control)) return 0;
      const strip = control.getBoundingClientRect();
      const below = strip.bottom - m.top + 6;
      return below > 0 && below < m.height * 0.4 ? below : 0;
    }
    return 0;
  }

  function makeButton(kind, host) {
    const slot = el('div', `ims-slot ims-${kind}`);
    const button = el('button', 'ims-button');
    button.type = 'button';
    button.append(svg(ICONS.save, 'ims-icon ims-save'), svg(ICONS.done, 'ims-icon ims-done'), svg(ICONS.stop, 'ims-icon ims-stop'), el('span', 'ims-ring'));
    slot.append(button);
    const entry = { kind, host, media: null, slot, button, busy: false, cancel: null };
    label(entry, kind === 'avatar' ? 'Download profile picture' : kind === 'highlight' ? 'Download highlight' : 'Download');
    // Instagram opens the post, likes it on a double click, or moves the story on, on clicks inside it.
    for (const type of ['mousedown', 'pointerdown', 'mouseup', 'pointerup', 'touchstart', 'touchend', 'dblclick', 'keydown', 'keyup', 'contextmenu']) {
      slot.addEventListener(type, (e) => e.stopPropagation());
    }
    button.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (entry.busy) entry.cancel?.();
      else if (menu?.entry === entry) closeMenu();
      else openMenu(entry);
    });
    slot.addEventListener('pointerenter', () => prefetch(entry));
    return entry;
  }

  function label(entry, text) {
    entry.button.setAttribute('aria-label', text);
    entry.button.title = text;
  }

  // ---------- finding what to put buttons on ----------

  // Near enough to the screen to want a button: within a screen and a half of it, either way.
  const visible = (r) => r.width > 0 && r.height > 0 && r.bottom > -1500 && r.top < innerHeight + 1500;

  // Drawn, not hidden: Instagram keeps the next story ready, see-through, behind the one showing.
  function seen(node) {
    for (let e = node, n = 0; e && e !== document.body && n < 25; e = e.parentElement, n++) {
      const style = getComputedStyle(e);
      if (style.visibility === 'hidden' || Number(style.opacity) < 0.2 || style.display === 'none') return false;
    }
    return true;
  }

  // The photo or video drawn on top at the middle of `node`: Instagram keeps the stories beside the one
  // showing ready in the same place, underneath it.
  function onTop(node) {
    const r = node.getBoundingClientRect();
    for (const e of document.elementsFromPoint(r.left + r.width / 2, r.top + r.height / 2)) {
      if (e.closest('.ims-ui, .ims-slot')) continue;
      if ((e.tagName !== 'IMG' && e.tagName !== 'VIDEO') || !seen(e)) continue;
      const q = e.getBoundingClientRect();
      if (q.width >= r.width * 0.8 && q.height >= r.height * 0.8) return e;
    }
    return null;
  }

  // A post's photo or video, not someone's round picture in a list of suggestions: Instagram's JSON
  // knows its file, or it's in (or is) a link to a post, or the page is a post's or the reels'.
  function postish(node, page) {
    const link = node.closest('a[href]');
    const known =
      lookUpElement(node) ||
      (link && codeOfLink(link)) ||
      [...(node.closest('article')?.querySelectorAll('a[href]') ?? [])].some(codeOfLink) ||
      ((page.kind === 'post' || page.kind === 'reels') && node.closest('main, [role="dialog"]'));
    if (!known) return false;
    const round = (e) => /^(50%|9999px|[1-9]\d{3,}px)$/.test(getComputedStyle(e).borderRadius);
    return !round(node) && !(node.parentElement && round(node.parentElement));
  }

  function scan() {
    const page = where();
    const wanted = new Set();
    const keep = (entry) => entry && wanted.add(entry.key);

    if (page.kind === 'story' || page.kind === 'highlight') {
      // The story in front is the largest one showing; the ones beside it are small previews, and the
      // next one waits see-through behind it.
      let best = null;
      let area = 0;
      for (const node of document.querySelectorAll('img, video')) {
        if (node.closest('.ims-ui')) continue;
        const r = node.getBoundingClientRect();
        if (r.height < 200 || r.width < 120 || r.bottom < 0 || r.top > innerHeight || !seen(node)) continue;
        if (r.width * r.height > area) {
          area = r.width * r.height;
          best = node;
        }
      }
      if (best) {
        best = onTop(best) ?? best;
        const frame = frameOf(best, best.closest('section'));
        keep(ensure(frame, frame, 'story', best, { page }));
      }
    } else {
      // A carousel's slides share one frame: the button goes by the slide that's showing in it. A reel's
      // video and its cover share one too: the one Instagram's JSON knows is the better guide.
      const shown = new Map(); // frame -> { node, area, known }
      for (const node of document.querySelectorAll('img, video')) {
        if (node.closest('.ims-ui, header, nav')) continue;
        const r = node.getBoundingClientRect();
        if (!visible(r) || r.width < 140 || r.height < 140 || !postish(node, page)) continue;
        const article = node.closest('article');
        const host = frameOf(node, article ?? node.closest('[role="dialog"], main'));
        const f = host.getBoundingClientRect();
        const area = Math.max(0, Math.min(r.right, f.right) - Math.max(r.left, f.left)) * Math.max(0, Math.min(r.bottom, f.bottom) - Math.max(r.top, f.top));
        const known = Boolean(lookUpElement(node));
        const before = shown.get(host);
        if (!before || area > before.area * 1.05 || (area >= before.area * 0.95 && known && !before.known)) shown.set(host, { node, area, known });
      }
      const kept = [];
      const order = [...shown].sort(([, a], [, b]) => Number(b.known) - Number(a.known) || b.area - a.area);
      for (const [host, found] of order) {
        const r = found.node.getBoundingClientRect();
        const twin = kept.some((other) => {
          const q = other.getBoundingClientRect();
          const shared = Math.max(0, Math.min(r.right, q.right) - Math.max(r.left, q.left)) * Math.max(0, Math.min(r.bottom, q.bottom) - Math.max(r.top, q.top));
          return shared >= Math.min(r.width * r.height, q.width * q.height) * 0.7;
        });
        if (twin) continue;
        kept.push(found.node);
        keep(ensure(host, host, 'post', found.node, { page }));
      }
    }

    if (page.kind === 'profile') {
      // The profile picture: the largest picture in the profile's header.
      const header = document.querySelector('main header') ?? document.querySelector('header');
      let best = null;
      let area = 0;
      for (const img of header?.querySelectorAll('img') ?? []) {
        const r = img.getBoundingClientRect();
        if (r.width >= 56 && r.width * r.height > area) {
          area = r.width * r.height;
          best = img;
        }
      }
      if (best) {
        const frame = frameOf(best, header);
        keep(ensure(frame, frame, 'avatar', best, { username: page.username }));
      }

      // Highlights: a link to them, or a cover Instagram's JSON knows. Their circles are Instagram's own
      // buttons, so the button floats over the page instead of going inside one.
      for (const img of document.querySelectorAll('main img')) {
        if (img === best || img.closest('.ims-ui')) continue;
        const r = img.getBoundingClientRect();
        if (!visible(r) || r.width < 36 || r.width > 140) continue;
        const link = img.closest('a[href*="/stories/highlights/"]');
        const id = link ? `highlight:${link.getAttribute('href').match(/highlights\/(\d{1,25})/)?.[1]}` : addressesOf(img).map((u) => byCover.get(fileOf(u))).find(Boolean);
        if (!id || !/^highlight:\d+$/.test(id)) continue;
        keep(ensure(img, document.body, 'highlight', img, { id, username: page.username, floating: true }));
      }
    }

    for (const [key, entry] of entries) {
      if (wanted.has(key) && key.isConnected) continue;
      if (entry.busy) continue; // finishes first; the toast says how it went
      entry.slot.remove();
      entries.delete(key);
    }
    document.documentElement.classList.toggle('ims-on-dark', isDark());
    follow();
    near(lastPointer);
  }

  // Showing the button while the pointer is on its photo or video. Instagram lays see-through boxes over
  // its photos (for double-click likes, tags and the like), so this goes by where the pointer is, not
  // by what it's over. A button under one of Instagram's bars that stay put (the one along the top of
  // the feed, when the post is scrolled up under it) is hidden.
  let lastPointer = null;
  let nearTimer = null;
  let nearAt = 0;
  function near(point) {
    nearAt = performance.now();
    const always = settings.show === 'always';
    for (const entry of entries.values()) {
      if (entry.floating) position(entry);
      const r = entry.media?.isConnected ? entry.media.getBoundingClientRect() : entry.host.getBoundingClientRect();
      const on = Boolean(point) && point.x >= r.left && point.x <= r.right && point.y >= r.top && point.y <= r.bottom;
      entry.slot.classList.toggle('ims-near', on);
      const showing = on || always || entry.busy || menu?.entry === entry;
      entry.slot.classList.toggle('ims-covered', showing && covered(entry));
    }
  }

  function covered(entry) {
    const r = entry.button.getBoundingClientRect();
    if (!r.width) return false;
    const x = r.left + r.width / 2;
    const y = r.top + r.height / 2;
    if (y < 0 || y > innerHeight || x < 0 || x > innerWidth) return true;
    if (entry.floating) return false;
    for (const e of document.elementsFromPoint(x, y)) {
      if (e.closest('.ims-ui, .ims-slot')) continue;
      // Something else of Instagram's on top. Only a bar that stays put as the page scrolls counts: a
      // post's own see-through boxes and overlays don't.
      const post = entry.host.closest('article, [role="dialog"]');
      if (post?.contains(e)) return false; // the post's own header, laid over its video
      for (let a = e; a && a !== document.body; a = a.parentElement) {
        if (a.contains(entry.host)) return false;
        const { position } = getComputedStyle(a);
        if (position === 'fixed' || position === 'sticky') return true;
      }
      return false;
    }
    return false;
  }

  // At once for the first move, then at most every 40 ms, and once more after the last.
  function track(e) {
    if (e) lastPointer = { x: e.clientX, y: e.clientY };
    if (performance.now() - nearAt > 40) return near(lastPointer);
    if (nearTimer) return;
    nearTimer = setTimeout(() => {
      nearTimer = null;
      near(lastPointer);
    }, 40);
  }
  document.addEventListener('pointermove', track, { passive: true, capture: true });
  document.addEventListener('pointerover', track, { passive: true, capture: true });
  window.addEventListener('scroll', () => track(null), { passive: true, capture: true });
  document.addEventListener('pointerleave', () => {
    lastPointer = null;
    near(null);
  });
  window.addEventListener('blur', () => near(null));

  // ---------- what a button saves ----------

  // The post an element belongs to: by its file name, then by the link around it, then by the post's
  // own links, then by the page's address.
  function postOf(entry) {
    const node = entry.media;
    const hit = lookUpElement(node) ?? coverOf(entry);
    if (hit && media.has(hit.pk)) return { pk: hit.pk, index: hit.index };
    const codes = [];
    const around = node.closest('a[href]');
    if (around) codes.push(codeOfLink(around));
    const article = node.closest('article');
    if (article) {
      const links = [...article.querySelectorAll('a[href]')].filter((a) => !a.closest('.ims-ui'));
      const timed = links.find((a) => a.querySelector('time') && codeOfLink(a));
      if (timed) codes.push(codeOfLink(timed));
      const counts = new Map();
      for (const a of links) {
        const code = codeOfLink(a);
        if (code) counts.set(code, (counts.get(code) ?? 0) + 1);
      }
      codes.push([...counts].sort((a, b) => b[1] - a[1])[0]?.[0]);
    }
    const page = where();
    if (page.code && (page.kind === 'post' || mostInView(entry))) codes.push(page.code);
    const code = codes.find(Boolean);
    if (!code) return null;
    const pk = byCode.get(code) ?? pkOfCode(code);
    return pk ? { pk, code, index: hit?.pk === pk ? hit.index : null } : null;
  }

  // A video plays from a blob address, which says nothing; the still Instagram shows before it plays
  // usually sits beside it, in the same frame, and its file is known.
  function coverOf(entry) {
    const m = entry.media.getBoundingClientRect();
    for (const box of [entry.host, entry.host.parentElement, entry.host.parentElement?.parentElement]) {
      if (!box) continue;
      const b = box.getBoundingClientRect();
      if (b.width * b.height > m.width * m.height * 2.5) break; // that's beyond this post
      for (const other of box.querySelectorAll('img, video')) {
        if (other === entry.media || other.closest('.ims-ui')) continue;
        // In the same place as the video (a carousel's other slides are beside it, not under it).
        const r = other.getBoundingClientRect();
        const shared = Math.max(0, Math.min(r.right, m.right) - Math.max(r.left, m.left)) * Math.max(0, Math.min(r.bottom, m.bottom) - Math.max(r.top, m.top));
        if (shared < m.width * m.height * 0.6) continue;
        const hit = lookUpElement(other);
        if (hit) return hit;
      }
    }
    return null;
  }

  // On the reels page each reel fills the screen; the address names the one in view.
  function mostInView(entry) {
    let best = null;
    let most = 0;
    for (const other of entries.values()) {
      if (other.kind !== 'post') continue;
      const r = other.host.getBoundingClientRect();
      const shown = Math.max(0, Math.min(r.bottom, innerHeight) - Math.max(r.top, 0)) * Math.max(0, Math.min(r.right, innerWidth) - Math.max(r.left, 0));
      if (shown > most) {
        most = shown;
        best = other;
      }
    }
    return best === entry;
  }

  // Which of a carousel's photos is showing: by file name, else by how far its slide is moved along.
  function carouselIndex(entry, post) {
    const hit = lookUpElement(entry.media);
    if (hit?.pk === post.pk) return hit.index;
    const slide = entry.media.closest('li');
    if (slide && post.items.length > 1) {
      const shift = new DOMMatrixReadOnly(getComputedStyle(slide).transform === 'none' ? undefined : getComputedStyle(slide).transform).m41;
      const width = slide.getBoundingClientRect().width;
      const at = width > 0 ? Math.round(shift / width) : NaN;
      if (Number.isInteger(at) && at >= 0 && at < post.items.length) return at;
    }
    return post.items.length === 1 ? 0 : null;
  }

  // Which of a reel's stories is showing. The address names it for a story, not for a highlight. A photo
  // on top with no video playing there is what's being looked at, so its file says which. Otherwise the
  // progress bars do (a video plays from a blob, and the still under it can be a neighbour's).
  // A wrong guess would save the wrong one without a word, so without a sure answer the menu asks which.
  function storyIndex(entry, reel) {
    const page = where();
    const bars = progressIndex(entry.host, reel.items.length);
    const hit = lookUpElement(entry.media);
    const file = hit ? reel.items.indexOf(hit.pk) : -1;
    const pick = (index, source) => {
      picked = { kind: entry.kind, page: page.kind, index, of: reel.items.length, source, bars, file };
      return index;
    };
    const address = page.pk ? reel.items.indexOf(page.pk) : -1;
    if (address >= 0) return pick(address, 'address');
    if (file >= 0 && entry.media.tagName === 'IMG' && !videoOver(entry.media)) return pick(file, 'photo');
    if (bars?.sure) return pick(bars.index, 'progress bars');
    if (file >= 0) return pick(file, 'file');
    return bars?.index != null ? pick(bars.index, 'full bars') : pick(null, 'unknown');
  }

  // A video drawn in the same place as this photo.
  function videoOver(node) {
    const r = node.getBoundingClientRect();
    const [x, y] = [r.left + r.width / 2, r.top + r.height / 2];
    return [...document.querySelectorAll('video')].some((video) => {
      const q = video.getBoundingClientRect();
      return q.left < x && q.right > x && q.top < y && q.bottom > y && seen(video);
    });
  }

  // The progress bars along the top of a story: a row of thin bars, one per story, across most of it.
  // The ones behind are full and the one playing is filling: a part-filled bar is a sure sign. With
  // full ones only, it's the next one, about to start. With none filled at all, they can't be read.
  function progressIndex(host, count) {
    if (count < 2) return count === 1 ? { index: 0, sure: true } : null;
    const frame = host.getBoundingClientRect();
    const root = host.closest('section') ?? host.parentElement?.parentElement ?? document.body;
    for (const row of root.querySelectorAll('div')) {
      if (row.childElementCount !== count || row.closest('.ims-ui')) continue;
      const r = row.getBoundingClientRect();
      if (r.width < frame.width * 0.5 || r.height > 20 || r.top < frame.top - 60 || r.top > frame.top + 90) continue;
      const bars = [...row.children];
      if (!bars.every((bar) => {
        const q = bar.getBoundingClientRect();
        return q.height > 0 && q.height <= 20 && q.width >= 1.5; // a highlight can have a hundred
      })) continue;
      const parts = bars.map(filled);
      const last = parts.findLastIndex((part) => part > 0.01);
      if (last < 0) return { index: null, sure: false };
      if (parts[last] < 0.98) return { index: last, sure: true };
      return { index: last + 1 < count ? last + 1 : null, sure: false };
    }
    return null;
  }

  // How much of a bar is filled: its widest solid part (the track under it is see-through). A finished
  // bar can be solid itself, with nothing in it. A part can also be slid in from the side, so only what
  // lies inside the bar counts.
  function filled(bar) {
    const box = bar.getBoundingClientRect();
    let most = 0;
    for (const part of [bar, ...bar.querySelectorAll('*')]) {
      const style = getComputedStyle(part);
      const colour = style.backgroundColor;
      let alpha = /^rgba/.test(colour) ? Number(colour.match(/([\d.]+)\)$/)?.[1] ?? 0) : /^rgb\(/.test(colour) ? 1 : 0;
      for (let e = part; alpha && e; e = e === bar ? null : e.parentElement) alpha *= Number(getComputedStyle(e).opacity);
      if (alpha < 0.7) continue;
      const r = part.getBoundingClientRect();
      most = Math.max(most, Math.min(r.right, box.right) - Math.max(r.left, box.left));
    }
    return box.width ? most / box.width : 0;
  }

  function reelOfUser(username) {
    for (const reel of reels.values()) if (!reel.id.startsWith('highlight:') && reel.user?.username === username) return reel;
    const pk = users.get(username)?.pk;
    return pk ? reels.get(pk) ?? null : null;
  }

  // Everything the menu shows, once Instagram has said what it is. Asks Instagram when it must.
  async function describe(entry) {
    if (entry.kind === 'post') {
      let found = postOf(entry);
      if (!found) return { error: "Couldn't tell which post this is. Open the post and try again." };
      if (!media.has(found.pk)) {
        await askPage('media', found.pk);
        found = { ...found, ...(postOf(entry) ?? {}) };
      }
      const post = media.get(found.pk);
      if (!post) {
        // Signed out, Instagram only hands a post over on the post's own page.
        if (found.code && where().code !== found.code) {
          return { error: "Instagram didn't hand over this post from here. Open it, then use the button on it.", open: `/p/${found.code}/`, opens: 'Open the post' };
        }
        return { error: "Couldn't load this post from Instagram. Reload the page and try again." };
      }
      const index = found.index ?? carouselIndex(entry, post);
      if (index != null) addShown(entry.media, post.items[index]);
      const user = post.user?.username ?? 'instagram';
      const base = `${user}_${post.code ?? post.pk}`;
      return {
        title: post.story ? 'Download story' : post.items.length > 1 ? 'Download post' : post.items[0].kind === 'video' ? 'Download video' : 'Download photo',
        items: post.items,
        index,
        now: (at) => {
          const again = postOf(at);
          return again?.pk === post.pk ? again.index ?? carouselIndex(at, post) : null;
        },
        single: (i) => (post.items.length > 1 ? `${base}_${i + 1}` : base),
        folder: base,
        all: 'All in this post',
      };
    }
    if (entry.kind === 'story') {
      const page = where();
      let reel = null;
      let user = null;
      if (page.kind === 'highlight') {
        reel = reels.get(page.id);
        if (!reel) {
          await askPage('reel', page.id);
          reel = reels.get(page.id);
        }
        user = reel?.user?.username ?? highlights.get(page.id)?.owner ?? null;
      } else {
        user = page.username;
        reel = reelOfUser(user);
        if (!reel || (page.pk && !reel.items.includes(page.pk))) {
          if (!users.get(user)?.pk) await askPage('profile', user);
          const pk = users.get(user)?.pk;
          if (pk) await askPage('reel', pk);
          reel = reelOfUser(user);
        }
      }
      if (!reel) {
        // Not in a reel Instagram has handed over: just the story on screen, if its own JSON is known.
        const hit = lookUpElement(entry.media);
        const own = hit && media.get(hit.pk);
        if (!own) return { error: "Couldn't load this story from Instagram. Reload the page and try again." };
        user = own.user?.username ?? user ?? 'instagram';
        return { title: 'Download story', items: [own.items[hit.index] ?? own.items[0]], index: 0, single: () => `${user}_story_${own.pk}`, folder: null };
      }
      const items = reel.items.map((pk) => media.get(pk)).filter(Boolean);
      user = user ?? 'instagram';
      const highlight = reel.id.startsWith('highlight:');
      const title = highlight ? safe(reel.title || highlights.get(reel.id)?.title || 'highlight') : '';
      const day = new Date().toISOString().slice(0, 10);
      const order = { ...reel, items: items.map((m) => m.pk) };
      return {
        title: highlight ? `Download highlight${reel.title ? `: ${reel.title}` : ''}` : 'Download story',
        items: items.map((m) => m.items[0]),
        index: storyIndex(entry, order),
        now: (at) => storyIndex(at, order),
        // Still this person's stories, or this highlight: Instagram moves on to the next by itself.
        same: () => {
          const here = where();
          return here.kind === page.kind && here.id === page.id && here.username === page.username;
        },
        single: (i) => (highlight ? `${user}_${title}_${i + 1}` : `${user}_story_${items[i].pk}`),
        folder: highlight ? `${user}_${title}` : `${user}_stories_${day}`,
        all: highlight ? 'The whole highlight' : `All of ${user}'s stories`,
      };
    }
    if (entry.kind === 'highlight') {
      let reel = reels.get(entry.id);
      if (!reel) {
        await askPage('reel', entry.id);
        reel = reels.get(entry.id);
      }
      if (!reel) {
        return {
          error: "Instagram didn't hand over this highlight from here. Open it, then use the button on it.",
          open: `/stories/highlights/${entry.id.split(':')[1]}/`,
          opens: 'Open the highlight',
        };
      }
      const items = reel.items.map((pk) => media.get(pk)).filter(Boolean);
      const user = reel.user?.username ?? entry.username ?? 'instagram';
      const name = reel.title || highlights.get(entry.id)?.title || '';
      const title = safe(name || 'highlight');
      return {
        title: `Download highlight${name ? `: ${name}` : ''}`,
        items: items.map((m) => m.items[0]),
        index: null,
        single: (i) => `${user}_${title}_${i + 1}`,
        folder: `${user}_${title}`,
        all: 'The whole highlight',
      };
    }
    // The profile picture, in the largest size Instagram has.
    const username = entry.username;
    let user = users.get(username);
    if (!user?.picture || user.picture.width < 1080) {
      if (!user?.pk) await askPage('profile', username);
      user = users.get(username);
      if (user?.pk) await askPage('user', user.pk);
      user = users.get(username);
    }
    if (!user?.picture) return { error: "Couldn't load this profile picture from Instagram. Reload the page and try again." };
    return {
      title: 'Download profile picture',
      items: [{ kind: 'photo', images: [user.picture], videos: [], seconds: 0, audio: false, picture: true }],
      index: 0,
      single: () => `${username}_profile_picture`,
      folder: null,
    };
  }

  // The sizes the page itself offers for a photo (its srcset), when they're larger than the JSON's: a
  // copy of the post that came as a preview may list only small ones.
  function addShown(node, item) {
    if (node?.tagName !== 'IMG' || !item?.images.length) return;
    const file = fileOf(item.images[0].url);
    const best = item.images[0];
    for (const part of (node.getAttribute('srcset') ?? '').split(',')) {
      const [url, w] = part.trim().split(/\s+/);
      const width = parseInt(w, 10);
      if (!url || !width || !isCdn(url) || fileOf(url) !== file || item.images.some((v) => v.url === url)) continue;
      item.images.push({ url, width, height: best.width ? Math.round((best.height * width) / best.width) : 0 });
    }
    item.images.sort((a, b) => b.width * b.height - a.width * a.height);
  }

  // Hovering the button asks Instagram ahead of the click, for posts the page's JSON didn't bring.
  function prefetch(entry) {
    if (entry.kind !== 'post' || cutOff()) return;
    const found = postOf(entry);
    if (found && !media.has(found.pk)) askPage('media', found.pk);
  }

  // A name part from free text (a highlight's title): letters, digits, dots, dashes and underscores.
  const safe = (s) =>
    String(s).normalize('NFC').replace(/[^\p{L}\p{N}._-]+/gu, '_').replace(/^[._]+|[._]+$/g, '').slice(0, 40) || 'highlight';

  // ---------- the menu ----------

  // { entry, root, d, selected, chosen, last, tabs, count, body, frame, lost, offers, held }. `selected` holds
  // the numbers of the photos and videos picked, from 0. Until someone picks for themselves (`chosen`),
  // it's the one showing. `frame` is the box a carousel's slides move along in, `lost` is since when the
  // menu's button has been gone, and `offers` which sizes of a video it shows.
  let menu = null;

  function pageColour() {
    for (const node of [document.body, document.documentElement]) {
      const colour = node && getComputedStyle(node).backgroundColor;
      if (colour && /^rgb\(/.test(colour)) return colour;
    }
    return matchMedia('(prefers-color-scheme: dark)').matches ? 'rgb(0, 0, 0)' : 'rgb(255, 255, 255)';
  }

  function isDark() {
    const [r, g, b] = (pageColour().match(/[\d.]+/g) ?? [255, 255, 255]).map(Number);
    return r * 0.299 + g * 0.587 + b * 0.114 < 128;
  }

  // An MP4 with its real width and height, once its file has said them (see loadSizes()).
  function measured(v) {
    const file = files.get(v.url);
    return file?.width ? { ...v, width: file.width, height: file.height } : v;
  }

  // Up to three sizes of a video, largest first: Original, Medium, Low. Instagram often lists one file
  // several times over. In front of them comes the picture with its sound apart, when that's sharper: it
  // nearly always is at more than 720p, and otherwise the files' own sizes tell.
  const NAMES = [[], ['Original'], ['Original', 'Low'], ['Original', 'Medium', 'Low']];
  const SHARPER = [[], ['Standard'], ['Standard', 'Low']];
  function videoSizes(item) {
    const seen = new Set();
    const list = item.videos.map(measured).filter((v) => {
      const keys = [fileOf(v.url) ?? v.url, v.width && v.height ? `${v.width}x${v.height}` : ''].filter(Boolean);
      const known = keys.some((key) => seen.has(key));
      keys.forEach((key) => seen.add(key));
      return !known;
    });
    const { sharp } = item;
    const lines = sharp && Math.min(sharp.width, sharp.height);
    const most = Math.max(0, ...list.map((v) => v.width * v.height));
    const better = sharp && (most ? sharp.width * sharp.height > most : lines > 720);
    const room = better ? 2 : 3;
    const picked = list.length <= room ? list : room === 2 ? [list[0], list.at(-1)] : [list[0], list[Math.floor(list.length / 2)], list.at(-1)];
    const names = (better ? SHARPER : NAMES)[picked.length];
    const sizes = picked.map((v, i) => [names[i], v]);
    return better ? [[lines >= 2160 ? '4K' : lines >= 1080 ? 'Full HD' : 'Sharpest', sharp], ...sizes] : sizes;
  }

  function extensionOf(url, kind) {
    if (kind === 'video') return 'mp4';
    try {
      const address = new URL(url);
      const stp = address.searchParams.get('stp') ?? '';
      if (/dst-webp/.test(stp)) return 'webp';
      if (/dst-jpe?g/.test(stp)) return 'jpg';
      const ending = address.pathname.toLowerCase().match(/\.(jpe?g|png|webp|heic)$/)?.[1];
      return ending ? ending.replace('jpeg', 'jpg') : 'jpg';
    } catch {
      return 'jpg';
    }
  }

  const bestFile = (item) => (item.kind === 'video' ? item.videos[0] : item.images[0]);

  // ---------- file sizes ----------

  const files = new Map(); // address -> { bytes, width, height }, or null when Instagram didn't say
  const measuring = new Map(); // address -> the promise of that, while it's on its way

  function loadSizes(urls) {
    const needed = [...new Set(urls)].filter((url) => !files.has(url) && !measuring.has(url));
    if (needed.length) {
      const answer = ask({ type: 'sizes', urls: needed }).catch(() => null).then((said) => {
        needed.forEach((url, i) => {
          files.set(url, said?.[i] ?? null);
          measuring.delete(url);
        });
      });
      for (const url of needed) measuring.set(url, answer);
    }
    return Promise.all(urls.map((url) => measuring.get(url)));
  }

  function megabytes(bytes) {
    if (!bytes) return '';
    const mb = bytes / 1048576;
    if (mb >= 100) return `${Math.round(mb)} MB`;
    if (mb >= 1) return `${mb.toFixed(1)} MB`;
    return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  }

  function showSizes() {
    for (const line of menu?.root.querySelectorAll('[data-size-of]') ?? []) {
      const parts = line.dataset.sizeOf.split(' ').map((url) => files.get(url));
      line.textContent = parts.includes(undefined) ? '…' : parts.includes(null) ? '' : megabytes(parts.reduce((sum, file) => sum + file.bytes, 0));
    }
  }

  const clock = (seconds) => {
    const whole = Math.round(seconds);
    const two = (n) => String(n).padStart(2, '0');
    const [h, m] = [Math.floor(whole / 3600), Math.floor(whole / 60) % 60];
    return `${h ? `${h}:${two(m)}` : m}:${two(whole % 60)}`;
  };

  async function openMenu(entry) {
    closeMenu();
    if (cutOff()) return toast(`${NAME} was updated. Reload the page to use it.`);
    const root = el('div', `ims-menu ims-ui${isDark() ? ' ims-dark' : ''}`);
    root.style.setProperty('--ims-page', pageColour());
    root.setAttribute('role', 'dialog');
    root.setAttribute('aria-label', 'Download');
    menu = { entry, root, d: null, selected: new Set(), chosen: false, last: null, frame: frameOfSlides(entry), lost: 0, offers: '' };
    entry.slot.classList.add('ims-open');
    entry.button.setAttribute('aria-expanded', 'true');
    for (const type of ['click', 'mousedown', 'pointerdown', 'mouseup', 'pointerup', 'keyup', 'keypress', 'wheel']) {
      root.addEventListener(type, (e) => e.stopPropagation());
    }
    // Space selects a thumbnail when it's pressed (below); letting go of it isn't a click as well.
    root.addEventListener('keyup', (e) => e.key === ' ' && e.target.matches('.ims-tab') && e.preventDefault());
    document.body.append(root);
    root.append(el('div', 'ims-note', 'Looking it up…'));
    place();

    let d;
    try {
      d = await describe(entry);
    } catch (err) {
      d = { error: `Something went wrong (${err?.message ?? err}). Reload the page and try again.` };
    }
    if (menu?.root !== root) return;
    if (d.error || !d.items?.length) {
      const said = d.error ?? 'Nothing to save here yet. Reload the page and try again.';
      lastError = `${entry.kind} on ${where().kind}: ${said}`;
      root.replaceChildren(el('div', 'ims-note', said));
      if (d.open) {
        const box = el('div', 'ims-section');
        option(box, d.opens, null, ICONS.stack, null, () => goTo(entry, d.open));
        root.append(box);
      }
      place();
      return;
    }
    menu.d = d;
    build();
    select(d.index == null ? [] : [d.index]);
    hold();
    root.querySelector('.ims-option')?.focus({ preventScroll: true, focusVisible: false });
    // A handful are ready before they're picked; a long highlight's come as they are.
    if (d.items.length <= 10) loadSizesOf(d.items);
    // Stories move along by themselves, and nothing on the page need change that scan() would notice.
    const following = setInterval(() => (menu?.root === root ? follow() : clearInterval(following)), 400);
  }

  // Instagram's pause button in an open story, while the story plays: known by its drawing, as its name
  // changes with the language.
  function pauseButton(media) {
    const box = media.getBoundingClientRect();
    for (const path of document.querySelectorAll('svg path')) {
      const icon = path.ownerSVGElement;
      if (!/^M15 1c-3\.3 0-6 1\.3-6 3v40/.test(path.getAttribute('d')) && !/^pause$/i.test(icon.getAttribute('aria-label'))) continue;
      const r = icon.getBoundingClientRect();
      if (r.width && r.left > box.left && r.right < box.right && r.top > box.top && r.top < box.top + 120) return icon.closest('button, [role="button"]');
    }
    return null;
  }

  // A story stands still while its menu is open: else the next one comes along mid-choice, and after the
  // last one Instagram closes the stories, menu and all. Once for each, so pressing play still plays it.
  // Not before it's known which one is showing: that's told by its progress bar, which has to have begun.
  function hold() {
    const { entry, held, d } = menu;
    if (entry.kind !== 'story' || !entry.media || held?.media === entry.media) return;
    if (!d || (d.now && d.items.length > 1 && d.now(entry) == null)) return;
    const button = pauseButton(entry.media);
    if (!button) return; // not drawn yet, or paused already
    button.click();
    menu.held = { media: entry.media, button };
  }

  // Lets it go on, unless it does already.
  function letGo({ held }) {
    if (held?.button.isConnected && held.media.isConnected && !pauseButton(held.media)) held.button.click();
  }

  // Opens a highlight as a click on its circle does, and its menu with it. The page stays, so from then on
  // the others can be had from their circles: Instagram has shown how it asks for them (see page.js).
  async function goTo(entry, path) {
    if (entry.kind !== 'highlight' || !entry.media?.isConnected) return location.assign(path);
    entry.media.click();
    for (let tries = 0; tries < 60; tries++) {
      await new Promise((r) => setTimeout(r, 100));
      if (menu) return; // they're elsewhere already
      if (location.pathname !== path) {
        if (tries < 25) continue;
        return location.assign(path);
      }
      const story = [...entries.values()].find((other) => other.kind === 'story' && other.button.isConnected);
      if (story && reels.has(entry.id)) return openMenu(story);
    }
  }

  function loadSizesOf(items) {
    const { root } = menu;
    const urls = items.flatMap((item) => (item.kind === 'video' ? videoSizes(item).flatMap(([, v]) => [v.url, v.sound]) : [item.images[0]?.url])).filter(Boolean);
    loadSizes(urls.slice(0, 24)).then(() => {
      if (menu?.root !== root) return;
      if (menu.offers === offers()) showSizes();
      else select(menu.selected); // the files turned out to be of other sizes than the page said
    });
  }

  // What the menu offers of the one video that's picked, to notice when that changes.
  function offers() {
    const [i] = menu.selected;
    const item = menu.selected.size === 1 ? menu.d.items[i] : null;
    return item?.kind === 'video' ? JSON.stringify(videoSizes(item)) : '';
  }

  // While the menu is open, the photo or video showing stays the one selected, until someone picks for
  // themselves. Not with the pointer on the menu: then it would change under a click on its way.
  function follow() {
    if (!menu) return;
    const { d, root } = menu;
    if (d?.same && !d.same()) return closeMenu(); // on to someone else's stories
    const button = buttonNow();
    if (button) {
      menu.lost = 0;
      if (button !== menu.entry) moveMenu(button);
    } else if (!menu.entry.button.isConnected) {
      // Instagram may still be drawing the next story, or sliding the carousel on.
      menu.lost ||= Date.now();
      if (!d || !(menu.entry.kind === 'story' || menu.frame?.isConnected) || Date.now() - menu.lost > 1500) closeMenu();
      return;
    }
    hold();
    if (!d?.now || menu.chosen || d.items.length < 2 || root.matches(':hover')) return;
    const at = d.now(menu.entry);
    if (at == null || (menu.selected.size === 1 && menu.selected.has(at))) return;
    select([at]);
  }

  // The button the menu belongs at now: a story's is drawn anew with each story, and each of a carousel's
  // slides can have its own. Null while there's none, or while the slides are still moving.
  function buttonNow() {
    const { entry, d, frame } = menu;
    if (entry.kind === 'story') return entry.button.isConnected ? entry : d && [...entries.values()].find((other) => other.kind === 'story') || null;
    if (!frame?.isConnected) return entry.button.isConnected ? entry : null;
    const box = frame.getBoundingClientRect();
    return [...entries.values()].find((other) => {
      if (other.kind !== 'post' || !frame.contains(other.host) || !other.media.isConnected) return false;
      const r = other.media.getBoundingClientRect();
      return Math.abs(r.left + r.width / 2 - (box.left + box.width / 2)) < r.width * 0.1;
    }) ?? null;
  }

  // The box a carousel's slides move along in: the one around them that cuts off what's outside it.
  function frameOfSlides(entry) {
    for (let e = entry.kind === 'post' ? entry.media.closest('li')?.parentElement : null; e && e !== document.body; e = e.parentElement) {
      if (e.tagName === 'ARTICLE' || e.tagName === 'MAIN') return null;
      if (getComputedStyle(e).overflowX !== 'visible') return e;
    }
    return null;
  }

  // Whether this is Instagram's own Next or Back: a button halfway up either side of the carousel, or
  // beside a story. By where it is, because its name is in the user's language.
  function isStep(target) {
    const button = target.closest?.('button, [role="button"]');
    if (!button || !menu.d || (menu.entry.kind === 'post' && !menu.frame)) return false;
    const box = (menu.frame ?? menu.entry.media).getBoundingClientRect();
    const b = button.getBoundingClientRect();
    const [x, y] = [b.left + b.width / 2, b.top + b.height / 2];
    const side = Math.min(Math.abs(x - box.left), Math.abs(x - box.right));
    const inside = x > box.left && x < box.right;
    return b.width < box.width * 0.4 && Math.abs(y - (box.top + box.height / 2)) < box.height * 0.15 && side < (inside ? 70 : menu.entry.kind === 'story' ? 110 : 0);
  }

  // The same menu at another button: the one on the next story, or on a carousel's next slide.
  function moveMenu(entry) {
    menu.entry.slot.classList.remove('ims-open');
    menu.entry.button.setAttribute('aria-expanded', 'false');
    menu.entry = entry;
    entry.slot.classList.add('ims-open');
    entry.button.setAttribute('aria-expanded', 'true');
    if (menu.d) select(menu.selected); // its choices start their downloads from the new button
  }

  // The part of the menu that stays: its title, and the photos and videos of a carousel, a story reel or
  // a highlight as thumbnails. A few are in a row; more are in a grid of four across.
  const IN_A_ROW = 5;
  function build() {
    const { d, root } = menu;
    const top = el('div', 'ims-top');
    const badge = el('span', 'ims-badge');
    badge.append(svg(ICONS.save, 'ims-icon'));
    menu.count = el('span', 'ims-count');
    top.append(badge, el('span', 'ims-top-title', d.title), menu.count);
    menu.body = el('div', 'ims-body');
    menu.tabs = null;
    if (d.items.length > 1) {
      menu.tabs = el('div', `ims-tabs${d.items.length > IN_A_ROW ? ' ims-grid' : ''}`);
      menu.tabs.setAttribute('role', 'group');
      menu.tabs.setAttribute('aria-label', 'Photos and videos');
      menu.tabs.append(...d.items.map(thumbnail));
    }
    root.replaceChildren(...[top, menu.tabs, menu.body].filter(Boolean));
  }

  function picture(item) {
    const thumb = [...item.images].reverse().find((v) => v.width >= 150) ?? item.images[0];
    if (!thumb) return null;
    const img = el('img');
    img.src = thumb.url;
    img.alt = '';
    img.decoding = 'async';
    img.addEventListener('error', () => img.remove());
    return img;
  }

  // A click picks one; its tick adds it to the others, or takes it out.
  function thumbnail(item, i) {
    const { length } = menu.d.items;
    const what = `${item.kind === 'video' ? 'Video' : 'Photo'} ${i + 1} of ${length}`;
    const cell = el('div', 'ims-cell');
    const tab = el('button', 'ims-tab');
    tab.type = 'button';
    tab.setAttribute('aria-label', what);
    const img = picture(item);
    if (img) {
      img.loading = 'lazy';
      tab.append(img);
    }
    if (item.kind === 'video') tab.append(svg(ICONS.film, 'ims-icon ims-tab-video'));
    tab.append(el('span', 'ims-tab-number', String(i + 1)));
    const tick = el('button', 'ims-tick');
    tick.type = 'button';
    tick.tabIndex = -1; // with the keyboard, Space on the thumbnail does this
    tick.title = 'Select several';
    tick.setAttribute('role', 'checkbox');
    tick.setAttribute('aria-label', `Select ${what}`);
    tick.append(svg(ICONS.done, 'ims-icon'));
    tab.addEventListener('click', (e) => {
      if (e.shiftKey) choose(i, 'range');
      else choose(i, e.ctrlKey || e.metaKey || menu.selected.size > 1 ? 'toggle' : 'only');
    });
    tick.addEventListener('click', (e) => choose(i, e.shiftKey ? 'range' : 'toggle'));
    cell.append(tab, tick);
    return cell;
  }

  // Someone's own pick, which stays as it is from then on.
  function choose(i, how) {
    const next = new Set(how === 'only' ? [] : menu.selected);
    if (how === 'toggle' && next.has(i)) next.delete(i);
    else next.add(i);
    if (how === 'range') {
      const from = menu.last ?? [...menu.selected][0] ?? i;
      for (let n = Math.min(from, i); n <= Math.max(from, i); n++) next.add(n);
    }
    menu.chosen = true;
    menu.last = i;
    select(next);
  }

  // The rest of the menu, for what's selected: one with its formats, several together, or none yet. And
  // "All" below.
  function select(indexes) {
    const { d, entry, root, tabs, body, count } = menu;
    const picks = [...indexes].sort((a, b) => a - b);
    const many = d.items.length > 1;
    menu.selected = new Set(picks);
    menu.offers = offers();
    const item = picks.length === 1 ? d.items[picks[0]] : null;

    count.textContent =
      picks.length > 1 ? `${picks.length} of ${d.items.length}`
      : many ? (item ? `${picks[0] + 1} / ${d.items.length}` : String(d.items.length))
      : item?.kind === 'video' && item.seconds ? clock(item.seconds)
      : '';
    count.hidden = !count.textContent;
    [...(tabs?.children ?? [])].forEach((cell, i) => {
      const on = menu.selected.has(i);
      cell.classList.toggle('ims-on', on);
      cell.firstChild.setAttribute('aria-pressed', String(on));
      cell.lastChild.setAttribute('aria-checked', String(on));
    });

    const into = settings.save === 'ask' ? 'as one ZIP' : 'into one folder';
    const batch = (numbers) => ({
      kind: 'batch',
      files: numbers.map((i) => {
        const best = bestFile(d.items[i]);
        return { url: best.url, name: `${d.folder}/${d.single(i)}.${extensionOf(best.url, d.items[i].kind)}` };
      }),
    });
    const parts = [];
    if (item) parts.push(formats(entry, d, item, picks[0]));
    else if (picks.length) parts.push(several(picks, `${tally(picks.map((i) => d.items[i]))}, ${into}`, batch));
    else parts.push(el('div', 'ims-note ims-pick', 'Pick one or more above, or save them all.'));
    if (many) {
      const box = el('div', 'ims-section ims-all');
      const all = option(box, `${d.all ?? 'All'} (${d.items.length})`, `${tally(d.items)}, ${into}`, ICONS.stack, null, () =>
        start(entry, batch(d.items.map((_, i) => i)), `${d.items.length} files`),
      );
      if (!picks.length) all.classList.add('ims-best');
      parts.push(box);
    }

    const focused = body.contains(document.activeElement);
    body.replaceChildren(...parts);
    if (focused) body.querySelector('.ims-option')?.focus({ preventScroll: true, focusVisible: false });
    showSizes();
    if (item) loadSizesOf([item]);
    place();
    if (!menu.chosen && picks.length) reveal(tabs?.children[picks[0]]);
  }

  // Scrolls the thumbnails, and nothing else on the page, to show this one with some around it.
  function reveal(cell) {
    if (!cell) return;
    const box = cell.parentElement;
    const [c, b] = [cell.getBoundingClientRect(), box.getBoundingClientRect()];
    box.scrollLeft += c.left + c.width / 2 - (b.left + b.width / 2);
    box.scrollTop += c.top + c.height / 2 - (b.top + b.height / 2);
  }

  function tally(items) {
    const photos = items.filter((item) => item.kind === 'photo').length;
    const videos = items.length - photos;
    return [photos && `${photos} ${photos === 1 ? 'photo' : 'photos'}`, videos && `${videos} ${videos === 1 ? 'video' : 'videos'}`].filter(Boolean).join(' and ');
  }

  // What's picked, when it's more than one: a single button for them all.
  function several(picks, detail, batch) {
    const { d, entry } = menu;
    const box = el('div', 'ims-section');
    const heading = el('div', 'ims-label');
    const clear = el('button', 'ims-clear', 'Clear');
    clear.type = 'button';
    clear.addEventListener('click', () => {
      // Back to the one showing, as when the menu opened.
      menu.chosen = false;
      menu.last = null;
      const at = d.now?.(menu.entry) ?? null;
      select(at == null ? [] : [at]);
    });
    heading.append(svg(ICONS.stack, 'ims-icon'), el('span', '', `${picks.length} selected`), clear);
    const row = el('div', 'ims-row');
    box.append(heading, row);
    const button = option(row, `Download ${picks.length}`, detail, null, null, () => start(entry, batch(picks), `${picks.length} files`));
    button.classList.add('ims-best');
    preview(button, picks.slice(0, 3).map((i) => d.items[i]));
    return box;
  }

  // A tiny picture of what a button saves, at its left: of up to three, one behind the other.
  function preview(button, items) {
    const images = items.map(picture).filter(Boolean);
    if (!images.length) return;
    const box = el('span', 'ims-preview');
    box.append(...images);
    button.classList.add('ims-pictured');
    button.prepend(box);
  }

  function option(box, title, detail, icon, size, run) {
    const button = el('button', `ims-option${icon ? ' ims-with-icon' : ''}`);
    button.type = 'button';
    if (icon) button.append(svg(icon, 'ims-icon'));
    const text = el('span', 'ims-option-text');
    text.append(el('span', 'ims-option-title', title));
    if (detail) text.append(el('span', 'ims-option-detail', detail));
    if (size) text.append(size);
    button.append(text);
    button.addEventListener('click', () => {
      closeMenu();
      run();
    });
    box.append(button);
    return button;
  }

  function sizeLine(...urls) {
    const line = el('span', 'ims-option-size', '…');
    line.dataset.sizeOf = urls.filter(Boolean).join(' ');
    return line;
  }

  function formats(entry, d, item, index) {
    const box = el('div', 'ims-section');
    const name = d.single(index);
    const heading = el('div', 'ims-label');
    const many = d.items.length > 1;
    heading.append(
      svg(item.picture ? ICONS.person : item.kind === 'video' ? ICONS.film : ICONS.photo, 'ims-icon'),
      el('span', '', item.picture ? 'Profile picture' : item.kind === 'video' ? (many ? 'This video' : 'Video') : many ? 'This photo' : 'Photo'),
    );
    box.append(heading);
    const row = el('div', 'ims-row');
    box.append(row);
    if (item.kind === 'video') {
      const sizes = videoSizes(item);
      for (const [title, v] of sizes) {
        const dims = v.width && v.height ? `${v.width}×${v.height}` : '';
        const file = `${title === 'Original' || title === 'Standard' ? name : `${name}_${v.width}x${v.height}`}.mp4`;
        const job = v === item.sharp ? { kind: 'join', url: v.url, sound: v.sound, name: file } : { kind: 'file', url: v.url, name: file };
        option(row, sizes.length > 1 ? title : 'MP4', dims, null, sizeLine(v.url, v.sound), () => start(entry, job, 'MP4'));
      }
      if (sizes[0][1] === item.sharp && item.sharp.codec !== 'avc1') {
        const format = item.sharp.codec === 'av01' ? 'AV1' : 'VP9';
        box.append(el('div', 'ims-fine', `${sizes[0][0]} is in a newer format (${format}). If it won't play somewhere, take ${sizes[1][0]}.`));
      }
      const more = el('div', 'ims-row ims-more');
      box.append(more);
      if (item.audio) {
        // The largest MP4 has the best sound. Its size follows from its length: 192 kbps throughout.
        const about = item.seconds ? ` · ≈ ${megabytes((item.seconds * MP3_KBPS * 1000) / 8)}` : '';
        option(more, 'MP3', `Sound${about}`, ICONS.note, null, () =>
          start(entry, { kind: 'mp3', url: item.videos[0].url, seconds: item.seconds, name: `${name}.mp3` }, 'MP3'),
        );
      }
      // GIFs get up to 480 pixels wide: the smallest MP4 that's still that sharp is plenty.
      const source = item.videos.map(measured).reverse().find((v) => Math.max(v.width, v.height) >= 480) ?? item.videos[0];
      option(more, 'GIF', item.seconds > GIF_SECONDS + 0.5 ? `First ${GIF_SECONDS} s` : 'Animated', ICONS.loop, null, () =>
        start(entry, { kind: 'gif', url: source.url, seconds: item.seconds, name: `${name}.gif` }, 'GIF'),
      );
      // The cover: the still Instagram shows before the video plays.
      if (item.images[0]) {
        const cover = item.images[0];
        option(more, 'Cover', 'The still, as a photo', ICONS.photo, null, () =>
          start(entry, { kind: 'file', url: cover.url, name: `${name}_cover.${extensionOf(cover.url, 'photo')}` }, 'Cover'),
        );
      }
    } else {
      const v = item.images[0];
      const ending = extensionOf(v.url, 'photo');
      option(row, item.picture ? 'Full size' : 'Photo', [ending.toUpperCase(), v.width && v.height ? `${v.width}×${v.height}` : ''].filter(Boolean).join(' · '), null, sizeLine(v.url), () =>
        start(entry, { kind: 'file', url: v.url, name: `${name}.${ending}` }, 'Photo'),
      );
    }
    row.firstChild?.classList.add('ims-best');
    if (row.firstChild) preview(row.firstChild, [item]);
    return box;
  }

  function place() {
    if (!menu) return;
    const button = buttonNow()?.button;
    if (!button) return; // it stays where it is until there's one again
    const at = button.getBoundingClientRect();
    if (at.bottom < 0 || at.top > innerHeight) return closeMenu();
    const { offsetWidth: w, offsetHeight: h } = menu.root;
    // By a carousel it goes beside the photo when there's room, so that Next and Back stay free.
    if (menu.frame) {
      const box = menu.frame.getBoundingClientRect();
      const sides = [box.left - 8 - w, box.right + 8];
      if (at.left + at.right > box.left + box.right) sides.reverse(); // the button's own side first
      const left = sides.find((x) => x >= 8 && x + w <= innerWidth - 8);
      if (left != null) {
        menu.root.style.left = `${left}px`;
        menu.root.style.top = `${Math.max(8, Math.min(at.top, innerHeight - 8 - h))}px`;
        return;
      }
    }
    const below = at.bottom + 6 + h <= innerHeight - 8;
    const fromRight = at.left + w > innerWidth - 8;
    menu.root.style.left = `${Math.max(8, fromRight ? at.right - w : at.left)}px`;
    menu.root.style.top = `${Math.max(8, below ? at.bottom + 6 : at.top - h - 6)}px`;
  }

  function closeMenu(focusButton = false) {
    if (!menu) return;
    const { entry, root } = menu;
    letGo(menu);
    menu = null;
    root.remove();
    entry.slot.classList.remove('ims-open');
    entry.button.setAttribute('aria-expanded', 'false');
    if (focusButton) entry.button.focus({ preventScroll: true });
  }

  document.addEventListener('pointerdown', (e) => {
    if (!menu || menu.root.contains(e.target) || menu.entry.slot.contains(e.target)) return;
    if (!isStep(e.target)) return closeMenu();
    // The menu goes along, and shows what's next again unless several are picked.
    if (menu.selected.size < 2) menu.chosen = false;
    for (const ms of [300, 600, 1000]) setTimeout(schedule, ms); // the slides take a moment, and needn't change the page
  }, true);
  window.addEventListener('keydown', (e) => {
    if (!menu) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopImmediatePropagation();
      closeMenu(true);
    } else if (menu.root.contains(e.target)) {
      e.stopImmediatePropagation(); // Instagram's own keys (arrows move stories along) stay out of it
      if (e.key.startsWith('Arrow')) {
        const all = [...menu.root.querySelectorAll('button:not(.ims-tick)')];
        const at = all.indexOf(document.activeElement);
        const step = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : -1;
        // In the grid, up and down go by rows, and out of it at its ends.
        const row = /Up|Down/.test(e.key) && document.activeElement.closest('.ims-grid') ? 4 : 1;
        const cells = menu.tabs?.childElementCount ?? 0;
        const to = row === 1 ? at + step : step > 0 ? Math.min(at + 4, cells) : at - 4 >= 0 ? at - 4 : all.length - 1;
        all[(to + all.length) % all.length]?.focus();
        e.preventDefault();
        menu.chosen = true; // it stays put for whoever is going through it
      } else if (e.key === ' ' && e.target.matches('.ims-tab')) {
        e.preventDefault();
        choose([...menu.tabs.children].indexOf(e.target.parentElement), 'toggle');
      }
    }
  }, true);
  window.addEventListener('scroll', (e) => {
    if (menu && !menu.root.contains(e.target)) place();
  }, { passive: true, capture: true });
  window.addEventListener('resize', place);

  // ---------- saving ----------

  function start(entry, job, what) {
    let port;
    try {
      port = ext.runtime.connect({ name: 'save' });
    } catch {
      return toast(`${NAME} was updated. Reload the page to keep using it.`);
    }
    const { slot, button } = entry;
    let over = false;
    const finish = (state) => {
      over = true;
      entry.busy = false;
      entry.cancel = null;
      slot.classList.remove('ims-busy', 'ims-waiting');
      label(entry, 'Download');
      try {
        port.disconnect();
      } catch {
        // already gone
      }
      if (state === 'done') {
        slot.classList.add('ims-saved');
        setTimeout(() => slot.classList.remove('ims-saved'), 2500);
      }
    };
    entry.busy = true;
    entry.cancel = () => {
      if (over) return;
      try {
        port.postMessage({ type: 'cancel' });
      } catch {
        // already gone
      }
      finish('cancelled');
    };
    slot.classList.add('ims-busy', 'ims-waiting');
    label(entry, 'Downloading… Click to cancel');
    port.onMessage.addListener((msg) => {
      if (over) return;
      if (msg.type === 'progress') {
        const part = Math.max(0, Math.min(1, Number(msg.part) || 0));
        slot.classList.toggle('ims-waiting', part === 0);
        button.style.setProperty('--ims-part', String(part));
        label(entry, `${what}: ${Math.round(part * 100)}%. Click to cancel`);
      } else if (msg.type === 'done') {
        finish('done');
        // `note` says why it isn't in the folder the user picked.
        const note = msg.note ? ` ${msg.note}` : '';
        if (job.kind === 'batch') {
          const failed = Number(msg.failed) || 0;
          const where = [...(msg.to ?? []), job.files[0].name.split('/')[0]].join(' › ');
          if (msg.zip) toast(`Saved ${job.files.length} files as one ZIP.`);
          else toast((failed ? `Saved ${job.files.length - failed} of ${job.files.length} to ${where}. ${failed} couldn't be downloaded.` : `Saved ${job.files.length} files to ${where}.`) + note);
        } else if (note) toast(`Saved to Downloads.${note}`);
      } else if (msg.type === 'error') {
        finish('error');
        toast(msg.message);
      } else if (msg.type === 'cancelled') {
        finish('cancelled');
      }
    });
    port.onDisconnect.addListener(() => {
      if (over) return;
      finish('error');
      toast('Saving stopped. Try again.');
    });
    port.postMessage({ type: 'start', job });
  }

  let toastTimer;
  function toast(text) {
    document.querySelector('.ims-toast')?.remove();
    const note = el('div', `ims-toast ims-ui${isDark() ? ' ims-dark' : ''}`, text);
    note.setAttribute('role', 'status');
    document.body.append(note);
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => note.remove(), 6000);
  }

  // ---------- for the toolbar panel ----------

  let lastError = '';
  let picked = null; // which story the last menu showed, and how that was worked out

  function pageScript() {
    return new Promise((resolve) => {
      const done = (value) => {
        window.removeEventListener('message', heard);
        resolve(value);
      };
      const heard = (e) => {
        if (e.source === window && e.data?.[TAG] === 'pong') done({ running: true, answers: Number(e.data.answers) || 0, headers: e.data.heard ?? [] });
      };
      window.addEventListener('message', heard);
      window.postMessage({ [TAG]: 'ping' }, location.origin);
      setTimeout(() => done({ running: false, answers: 0 }), 500);
    });
  }

  // How Instagram's page is built around the first large photo or video, as element names only: no text,
  // names, addresses or numbers from the page.
  function layout() {
    const all = (selector, root = document) => [...root.querySelectorAll(selector)];
    const name = (e) => e.tagName.toLowerCase() + (e.getAttribute('role') ? `@${e.getAttribute('role')}` : '') + (e.tagName === 'A' ? `[${codeOfLink(e) ? 'post' : /\/stories\//.test(e.getAttribute('href') ?? '') ? 'story' : 'link'}]` : '');
    const big = all('img, video').filter((n) => {
      const r = n.getBoundingClientRect();
      return r.width >= 140 && r.height >= 140 && !n.closest('.ims-ui');
    });
    const around = [];
    for (let e = big[0]; e && e !== document.body && around.length < 30; e = e.parentElement) around.push(name(e));
    return {
      articles: all('article').length,
      dialogs: all('[role="dialog"]').length,
      images: all('img').length,
      videos: all('video').length,
      bigMedia: big.length,
      bigMediaKnown: big.filter((n) => lookUpElement(n)).length,
      blobVideos: all('video').filter((v) => (v.currentSrc || v.src).startsWith('blob:')).length,
      postLinks: all('a[href]').filter((a) => codeOfLink(a)).length,
      highlightLinks: all('a[href*="/stories/highlights/"]').length,
      sections: all('section').length,
      headers: all('header').length,
      around,
    };
  }

  ext.runtime.onMessage.addListener((msg, sender, reply) => {
    if (msg?.type !== 'status') return undefined;
    pageScript().then((page) => {
      const counts = { post: 0, story: 0, avatar: 0, highlight: 0 };
      for (const entry of entries.values()) counts[entry.kind]++;
      reply({
        counts,
        details: {
          version: ext.runtime.getManifest().version,
          page: where().kind,
          pageScript: page,
          known: { media: media.size, reels: reels.size, users: users.size, highlights: highlights.size, files: byFile.size },
          buttons: counts,
          lastError,
          asked: answers,
          picked,
          settings: { corner: document.documentElement.dataset.imsCorner, show: document.documentElement.dataset.imsShow },
          ...layout(),
        },
      });
    });
    return true;
  });

  // ---------- keeping up with the page ----------

  let scheduled = false;
  function schedule() {
    if (scheduled) return;
    scheduled = true;
    // A timer rather than requestAnimationFrame, which doesn't run in a background tab.
    setTimeout(() => {
      scheduled = false;
      if (!document.body) return;
      try {
        scan();
      } catch (err) {
        lastError = String(err?.message ?? err);
      }
    }, 150);
  }
  const observer = new MutationObserver(schedule);
  observer.observe(document, { childList: true, subtree: true, attributes: true, attributeFilter: ['src', 'srcset'] });
  window.addEventListener('scroll', schedule, { passive: true, capture: true });
  window.addEventListener('resize', schedule);

  // When the extension is updated, reloaded or switched off, the browser leaves this copy running in
  // open tabs, cut off from the extension. Then this one takes its buttons away, so an old version
  // doesn't linger on the page.
  const alive = setInterval(() => {
    if (ext.runtime?.id) return;
    clearInterval(alive);
    observer.disconnect();
    closeMenu();
    for (const leftover of document.querySelectorAll('.ims-slot')) leftover.remove();
  }, 2000);
  schedule();
})();
