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
  const TAG = 'igMediaSaver';

  // ---------- settings: where the button sits, and whether it waits for the pointer ----------

  function applySettings(saved) {
    const { corner, show } = SETTINGS.normalize(saved);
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
    return {
      pk: isPk(it.pk) ? String(it.pk) : null,
      kind: it.kind === 'video' && videos.length ? 'video' : 'photo',
      images,
      videos,
      seconds: Number(it.seconds) || 0,
      audio: it.audio !== false,
    };
  }

  function remember(data) {
    for (const raw of Array.isArray(data.media) ? data.media : []) {
      if (!isPk(raw?.pk)) continue;
      const items = (Array.isArray(raw.items) ? raw.items : []).map(cleanItem).filter(Boolean);
      if (!items.length) continue;
      const known = media.get(raw.pk);
      if (known && known.items.length > items.length) continue; // a preview of what's already here whole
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
      answer.then((reply) => reply.ok || asking.delete(key));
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

  function ensure(host, kind, node, extra = {}) {
    if (!host || PLAIN_TAGS.has(host.tagName)) return null;
    let entry = entries.get(host);
    if (entry && entry.kind !== kind) {
      if (entry.busy) return entry;
      entry.slot.remove();
      entries.delete(host);
      entry = null;
    }
    if (!entry) {
      entry = makeButton(kind, host);
      entries.set(host, entry);
    }
    entry.media = node;
    Object.assign(entry, extra);
    if (entry.slot.parentElement !== host) {
      if (getComputedStyle(host).position === 'static') host.classList.add('ims-host');
      host.append(entry.slot);
    }
    return entry;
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
    const keep = (entry) => entry && wanted.add(entry.host);

    if (page.kind === 'story' || page.kind === 'highlight') {
      // The story in front is the largest; the ones beside it are small previews.
      let best = null;
      let area = 0;
      for (const node of document.querySelectorAll('img, video')) {
        if (node.closest('.ims-ui')) continue;
        const r = node.getBoundingClientRect();
        if (r.height < 200 || r.width < 120 || r.bottom < 0 || r.top > innerHeight) continue;
        if (r.width * r.height > area) {
          area = r.width * r.height;
          best = node;
        }
      }
      if (best) keep(ensure(frameOf(best, best.closest('section')), 'story', best, { page }));
    } else {
      // A carousel's slides share one frame: the button goes by the slide that's showing in it.
      const shown = new Map(); // frame -> { node, area }
      for (const node of document.querySelectorAll('img, video')) {
        if (node.closest('.ims-ui, header, nav')) continue;
        const r = node.getBoundingClientRect();
        if (!visible(r) || r.width < 140 || r.height < 140 || !postish(node, page)) continue;
        const article = node.closest('article');
        const host = frameOf(node, article ?? node.closest('[role="dialog"], main'));
        const f = host.getBoundingClientRect();
        const area = Math.max(0, Math.min(r.right, f.right) - Math.max(r.left, f.left)) * Math.max(0, Math.min(r.bottom, f.bottom) - Math.max(r.top, f.top));
        if (!shown.has(host) || area > shown.get(host).area) shown.set(host, { node, area });
      }
      for (const [host, { node }] of shown) keep(ensure(host, 'post', node, { page }));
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
      if (best) keep(ensure(frameOf(best, header), 'avatar', best, { username: page.username }));

      // Highlights: a link to them, or a cover Instagram's JSON knows.
      for (const img of document.querySelectorAll('main img')) {
        if (img === best || img.closest('.ims-ui')) continue;
        const r = img.getBoundingClientRect();
        if (!visible(r) || r.width < 36 || r.width > 140) continue;
        const link = img.closest('a[href*="/stories/highlights/"]');
        const id = link ? `highlight:${link.getAttribute('href').match(/highlights\/(\d{1,25})/)?.[1]}` : addressesOf(img).map((u) => byCover.get(fileOf(u))).find(Boolean);
        if (!id || !/^highlight:\d+$/.test(id)) continue;
        keep(ensure(frameOf(img, link ?? img.closest('li') ?? img.parentElement?.parentElement), 'highlight', img, { id, username: page.username }));
      }
    }

    for (const [host, entry] of entries) {
      if (wanted.has(host) && host.isConnected) continue;
      if (entry.busy) continue; // finishes first; the toast says how it went
      entry.slot.remove();
      entries.delete(host);
      if (menu?.entry === entry) closeMenu();
    }
    document.documentElement.classList.toggle('ims-on-dark', isDark());
    if (menu && !menu.entry.button.isConnected) closeMenu();
    near(lastPointer);
  }

  // Showing the button while the pointer is on its photo or video. Instagram lays see-through boxes over
  // its photos (for double-click likes, tags and the like), so this goes by where the pointer is, not
  // by what it's over.
  let lastPointer = null;
  let nearTimer = null;
  function near(point) {
    for (const entry of entries.values()) {
      const r = entry.host.getBoundingClientRect();
      const on = Boolean(point) && point.x >= r.left && point.x <= r.right && point.y >= r.top && point.y <= r.bottom;
      entry.slot.classList.toggle('ims-near', on);
    }
  }
  document.addEventListener('pointermove', (e) => {
    lastPointer = { x: e.clientX, y: e.clientY };
    if (nearTimer) return;
    nearTimer = setTimeout(() => {
      nearTimer = null;
      near(lastPointer);
    }, 40);
  }, { passive: true, capture: true });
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
    const hit = lookUpElement(node);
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

  // Which of a reel's stories is showing: by file name, by the story's pk in the address, else by the
  // progress bars along its top (full ones are behind, the filling one is this one).
  function storyIndex(entry, reel) {
    const hit = lookUpElement(entry.media);
    if (hit) {
      const at = reel.items.indexOf(hit.pk);
      if (at >= 0) return at;
    }
    const page = where();
    if (page.pk) {
      const at = reel.items.indexOf(page.pk);
      if (at >= 0) return at;
    }
    return progressIndex(entry.host, reel.items.length);
  }

  function progressIndex(host, count) {
    if (count < 2) return 0;
    const root = host.closest('section') ?? host.parentElement?.parentElement ?? document.body;
    for (const row of root.querySelectorAll('div')) {
      if (row.childElementCount !== count) continue;
      const bars = [...row.children].map((bar) => ({ bar, r: bar.getBoundingClientRect() }));
      if (!bars.every(({ r }) => r.height > 0 && r.height <= 5 && r.width >= 4)) continue;
      let full = 0;
      for (const { bar, r } of bars) {
        const fill = bar.firstElementChild?.getBoundingClientRect();
        const part = fill && r.width ? fill.width / r.width : 0;
        if (part >= 0.98) full++;
        else if (part > 0.01) return bars.findIndex((b) => b.bar === bar);
        else break;
      }
      return Math.min(full, count - 1);
    }
    return null;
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
      if (!post) return { error: "Couldn't load this post from Instagram. Reload the page and try again." };
      const user = post.user?.username ?? 'instagram';
      const base = `${user}_${post.code ?? post.pk}`;
      return {
        title: post.story ? 'Download story' : post.items.length > 1 ? 'Download post' : post.items[0].kind === 'video' ? 'Download video' : 'Download photo',
        items: post.items,
        index: found.index ?? carouselIndex(entry, post),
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
      return {
        title: highlight ? `Download highlight${reel.title ? `: ${reel.title}` : ''}` : 'Download story',
        items: items.map((m) => m.items[0]),
        index: storyIndex(entry, { ...reel, items: items.map((m) => m.pk) }),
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
      if (!reel) return { error: "Couldn't load this highlight from Instagram. Open it and try again." };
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

  let menu = null; // { entry, root, d, index }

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

  // Up to three sizes of a video, largest first: Original, Medium, Low.
  const NAMES = [[], ['Original'], ['Original', 'Low'], ['Original', 'Medium', 'Low']];
  function videoSizes(item) {
    const seen = new Set();
    const list = item.videos.filter((v) => {
      const key = v.width && v.height ? `${v.width}x${v.height}` : v.url;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    const picked = list.length <= 3 ? list : [list[0], list[Math.floor(list.length / 2)], list[list.length - 1]];
    return picked.map((v, i) => [NAMES[picked.length][i], v]);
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

  const fileSizes = new Map(); // address -> bytes, or null when Instagram didn't say

  async function loadSizes(urls) {
    const needed = [...new Set(urls)].filter((url) => !fileSizes.has(url));
    if (!needed.length) return;
    const answer = await ask({ type: 'sizes', urls: needed }).catch(() => null);
    needed.forEach((url, i) => fileSizes.set(url, answer?.[i] ?? null));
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
      const known = fileSizes.get(line.dataset.sizeOf);
      line.textContent = known === undefined ? '…' : megabytes(known);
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
    menu = { entry, root, d: null, index: null };
    entry.slot.classList.add('ims-open');
    entry.button.setAttribute('aria-expanded', 'true');
    for (const type of ['click', 'mousedown', 'pointerdown', 'mouseup', 'pointerup', 'keyup', 'keypress', 'wheel']) {
      root.addEventListener(type, (e) => e.stopPropagation());
    }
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
      root.replaceChildren(el('div', 'ims-note', d.error ?? 'Nothing to save here yet. Reload the page and try again.'));
      place();
      return;
    }
    menu.d = d;
    show(d.index);
    root.querySelector('.ims-option')?.focus({ preventScroll: true, focusVisible: false });
    const urls = d.items.flatMap((item) => (item.kind === 'video' ? videoSizes(item).map(([, v]) => v.url) : [item.images[0].url]));
    loadSizes(urls.slice(0, 24)).then(() => {
      if (menu?.root === root) showSizes();
    });
  }

  // The menu for one photo or video, with the others (of a carousel, a story reel or a highlight) as
  // thumbnails above, and "All" below.
  function show(index) {
    const { d, root, entry } = menu;
    menu.index = index;
    const many = d.items.length > 1;
    const item = index == null ? null : d.items[index];

    const top = el('div', 'ims-top');
    const badge = el('span', 'ims-badge');
    badge.append(svg(ICONS.save, 'ims-icon'));
    top.append(badge, el('span', 'ims-top-title', d.title));
    if (many) top.append(el('span', 'ims-count', index == null ? String(d.items.length) : `${index + 1} / ${d.items.length}`));
    else if (item?.kind === 'video' && item.seconds) top.append(el('span', 'ims-count', clock(item.seconds)));
    const parts = [top];

    if (many) {
      const tabs = el('div', 'ims-tabs');
      d.items.forEach((other, i) => {
        const tab = el('button', 'ims-tab');
        tab.type = 'button';
        tab.setAttribute('aria-pressed', String(i === index));
        tab.setAttribute('aria-label', `${other.kind === 'video' ? 'Video' : 'Photo'} ${i + 1} of ${d.items.length}`);
        const thumb = [...other.images].reverse().find((v) => v.width >= 150) ?? other.images[0];
        if (thumb) {
          const img = el('img');
          img.src = thumb.url;
          img.alt = '';
          img.loading = 'lazy';
          img.decoding = 'async';
          img.addEventListener('error', () => img.remove());
          tab.append(img);
        }
        if (other.kind === 'video') tab.append(svg(ICONS.film, 'ims-icon ims-tab-video'));
        tab.append(el('span', 'ims-tab-number', String(i + 1)));
        tab.addEventListener('click', () => {
          show(i);
          menu?.root.querySelectorAll('.ims-tab')[i]?.focus({ preventScroll: true });
        });
        tabs.append(tab);
      });
      parts.push(tabs);
    }

    if (item) parts.push(formats(entry, d, item, index, !many || index != null));
    else parts.push(el('div', 'ims-note ims-pick', 'Pick one above, or save them all.'));

    if (many) {
      const box = el('div', 'ims-section ims-all');
      const photos = d.items.filter((it) => it.kind === 'photo').length;
      const videos = d.items.length - photos;
      const what = [photos && `${photos} ${photos === 1 ? 'photo' : 'photos'}`, videos && `${videos} ${videos === 1 ? 'video' : 'videos'}`].filter(Boolean).join(' and ');
      const all = option(box, `${d.all ?? 'All'} (${d.items.length})`, `${what}, into one folder`, ICONS.stack, null, () => {
        const files = d.items.map((it, i) => {
          const best = bestFile(it);
          return { url: best.url, name: `${d.folder}/${d.single(i)}.${extensionOf(best.url, it.kind)}` };
        });
        start(entry, { kind: 'batch', files }, `${d.items.length} files`);
      });
      if (!item) all.classList.add('ims-best');
      parts.push(box);
    }

    root.replaceChildren(...parts);
    showSizes();
    place();
    root.querySelector('.ims-tab[aria-pressed="true"]')?.scrollIntoView({ block: 'nearest', inline: 'center' });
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

  function sizeLine(url) {
    const line = el('span', 'ims-option-size', '…');
    line.dataset.sizeOf = url;
    return line;
  }

  function formats(entry, d, item, index, primary) {
    const box = el('div', 'ims-section');
    const name = d.single(index);
    const heading = el('div', 'ims-label');
    const many = d.items.length > 1;
    heading.append(
      svg(item.picture ? ICONS.person : item.kind === 'video' ? ICONS.film : ICONS.photo, 'ims-icon'),
      el('span', '', item.picture ? 'Profile picture' : `${many ? 'This ' : ''}${item.kind === 'video' ? 'video' : 'photo'}`),
    );
    box.append(heading);
    const row = el('div', 'ims-row');
    box.append(row);
    if (item.kind === 'video') {
      const sizes = videoSizes(item);
      for (const [title, v] of sizes) {
        const dims = v.width && v.height ? `${v.width}×${v.height}` : 'MP4';
        const file = title === 'Original' ? name : `${name}_${v.width}x${v.height}`;
        option(row, sizes.length > 1 ? title : 'MP4', dims, null, sizeLine(v.url), () => start(entry, { kind: 'file', url: v.url, name: `${file}.mp4` }, 'MP4'));
      }
      if (item.audio) {
        const more = el('div', 'ims-row ims-more');
        box.append(more);
        const about = item.seconds ? ` · ≈ ${megabytes((item.seconds * MP3_KBPS * 1000) / 8)}` : '';
        option(more, 'MP3', `The sound${about}`, ICONS.note, null, () =>
          start(entry, { kind: 'mp3', url: item.videos[0].url, seconds: item.seconds, name: `${name}.mp3` }, 'MP3'),
        );
        // The cover: the still Instagram shows before the video plays.
        if (item.images[0]) {
          const cover = item.images[0];
          option(more, 'Cover', 'The still, as a photo', ICONS.photo, null, () =>
            start(entry, { kind: 'file', url: cover.url, name: `${name}_cover.${extensionOf(cover.url, 'photo')}` }, 'Cover'),
          );
        }
      }
    } else {
      const v = item.images[0];
      const ending = extensionOf(v.url, 'photo');
      option(row, item.picture ? 'Full size' : 'Photo', [ending.toUpperCase(), v.width && v.height ? `${v.width}×${v.height}` : ''].filter(Boolean).join(' · '), null, sizeLine(v.url), () =>
        start(entry, { kind: 'file', url: v.url, name: `${name}.${ending}` }, 'Photo'),
      );
    }
    if (primary) row.firstChild?.classList.add('ims-best');
    return box;
  }

  function place() {
    if (!menu) return;
    const at = menu.entry.button.getBoundingClientRect();
    if (!menu.entry.button.isConnected || at.bottom < 0 || at.top > innerHeight) return closeMenu();
    const { offsetWidth: w, offsetHeight: h } = menu.root;
    const below = at.bottom + 6 + h <= innerHeight - 8;
    const fromRight = at.left + w > innerWidth - 8;
    menu.root.style.left = `${Math.max(8, fromRight ? at.right - w : at.left)}px`;
    menu.root.style.top = `${Math.max(8, below ? at.bottom + 6 : at.top - h - 6)}px`;
  }

  function closeMenu(focusButton = false) {
    if (!menu) return;
    const { entry, root } = menu;
    menu = null;
    root.remove();
    entry.slot.classList.remove('ims-open');
    entry.button.setAttribute('aria-expanded', 'false');
    if (focusButton) entry.button.focus({ preventScroll: true });
  }

  document.addEventListener('pointerdown', (e) => {
    if (menu && !menu.root.contains(e.target) && !menu.entry.slot.contains(e.target)) closeMenu();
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
        const all = [...menu.root.querySelectorAll('button')];
        const step = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : -1;
        all[(all.indexOf(document.activeElement) + step + all.length) % all.length]?.focus();
        e.preventDefault();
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
        if (job.kind === 'batch') {
          const failed = Number(msg.failed) || 0;
          toast(failed ? `Saved ${job.files.length - failed} of ${job.files.length}. ${failed} couldn't be downloaded.` : `Saved ${job.files.length} files to your Downloads, in the folder ${job.files[0].name.split('/')[0]}.`);
        }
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
