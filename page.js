// Runs in the page's own world. Instagram loads posts, stories, highlights and profiles as JSON; this
// reads the photo and video addresses out of those answers (and out of the JSON Instagram puts in the
// page itself) and hands them to content.js. It changes nothing on the page.
//
// When content.js needs something the page hasn't loaded (a post that was already there, a whole
// highlight, a profile picture in full size), it asks here, and this asks Instagram the way Instagram's
// own page does: from instagram.com, signed in as the user. Only when the user clicks a download button,
// and only Instagram itself.
(() => {
  'use strict';
  if (window.__igMediaSaver) return;
  window.__igMediaSaver = true;

  const TAG = 'igMediaSaver';
  const post = (message) => window.postMessage({ [TAG]: message.type, ...message }, location.origin);
  let answers = 0; // JSON answers with media in them, for the toolbar panel's details

  // ---------- reading Instagram's JSON ----------

  const text = (v) => (v == null ? '' : String(v));
  const isPk = (v) => /^\d{1,25}$/.test(text(v));
  const isCdn = (url) => {
    try {
      const { protocol, hostname } = new URL(url);
      return protocol === 'https:' && /(^|\.)(cdninstagram\.com|fbcdn\.net)$/.test(hostname);
    } catch {
      return false;
    }
  };

  // Every size Instagram offers, largest first.
  function sized(list) {
    const seen = new Set();
    return list
      .filter((v) => v.url && isCdn(v.url) && !seen.has(v.url) && seen.add(v.url))
      .sort((a, b) => b.width * b.height - a.width * a.height);
  }

  function imagesOf(node) {
    const list = [];
    const add = (url, width, height) => list.push({ url: text(url), width: Number(width) || 0, height: Number(height) || 0 });
    for (const c of node.image_versions2?.candidates ?? []) add(c?.url, c?.width, c?.height);
    for (const r of node.display_resources ?? []) add(r?.src, r?.config_width, r?.config_height);
    const w = node.original_width ?? node.dimensions?.width;
    const h = node.original_height ?? node.dimensions?.height;
    if (node.display_url) add(node.display_url, w, h);
    if (node.display_src) add(node.display_src, w, h);
    return sized(list);
  }

  function videosOf(node) {
    const list = [];
    const add = (url, width, height) => list.push({ url: text(url), width: Number(width) || 0, height: Number(height) || 0 });
    // Without a size where Instagram doesn't say: the one it gives for the post is what was uploaded, and
    // the file can be smaller. content.js finds out from the file itself.
    for (const v of node.video_versions ?? []) add(v?.url, v?.width, v?.height);
    if (node.video_url) add(node.video_url);
    return sized(list);
  }

  // The sharpest picture there is of a video. Instagram's own player gets its picture and its sound as
  // separate files, listed in a manifest (MPEG-DASH), and often there's a 1080p picture among them where
  // the MP4s with both are 720p. convert.js puts the two together. Read as text: Instagram's page may
  // forbid parsing it as XML.
  const EASIEST = ['avc1', 'vp09', 'av01']; // for the same size, the kind that plays in the most places
  function sharpOf(node) {
    const manifest = node.video_dash_manifest;
    if (typeof manifest !== 'string' || manifest.length > 1000000) return null;
    const files = [...manifest.matchAll(/<Representation\b([^>]*)>([\s\S]*?)<\/Representation>/g)].map(([, tag, inside]) => {
      const say = (name) => tag.match(new RegExp(`\\b${name}="([^"]*)"`))?.[1] ?? '';
      return {
        url: text(inside.match(/<BaseURL>\s*([^<\s]+)\s*<\/BaseURL>/)?.[1]).replaceAll('&amp;', '&'),
        codec: say('codecs').split('.')[0],
        width: Number(say('width')) || 0,
        height: Number(say('height')) || 0,
        rate: Number(say('bandwidth')) || 0,
      };
    }).filter((f) => isCdn(f.url));
    const picture = files
      .filter((f) => f.width && f.height && EASIEST.includes(f.codec))
      .sort((a, b) => b.width * b.height - a.width * a.height || EASIEST.indexOf(a.codec) - EASIEST.indexOf(b.codec) || b.rate - a.rate)[0];
    const sound = files.filter((f) => f.codec === 'mp4a').sort((a, b) => b.rate - a.rate)[0];
    if (!picture || (!sound && node.has_audio !== false)) return null;
    return { url: picture.url, width: picture.width, height: picture.height, codec: picture.codec, sound: sound?.url ?? null };
  }

  const childrenOf = (node) =>
    Array.isArray(node.carousel_media)
      ? node.carousel_media
      : Array.isArray(node.edge_sidecar_to_children?.edges)
        ? node.edge_sidecar_to_children.edges.map((e) => e?.node).filter(Boolean)
        : null;

  const pkOf = (node) => {
    const pk = text(node.pk ?? node.id).split('_')[0];
    return isPk(pk) ? pk : null;
  };

  const isMedia = (node) =>
    Boolean(node.image_versions2 || node.video_versions || node.carousel_media || node.edge_sidecar_to_children || node.display_url || node.display_resources);

  // One photo or video.
  function item(node) {
    const videos = videosOf(node);
    const images = imagesOf(node);
    if (!videos.length && !images.length) return null;
    return {
      pk: pkOf(node),
      kind: videos.length || node.media_type === 2 || node.is_video ? 'video' : 'photo',
      images,
      videos,
      sharp: videos.length ? sharpOf(node) : null,
      seconds: Number(node.video_duration) || 0,
      audio: node.has_audio !== false,
    };
  }

  function userOf(node) {
    const u = node.user ?? node.owner;
    const username = text(u?.username);
    return /^[A-Za-z0-9._]{1,30}$/.test(username) ? { pk: pkOf(u) ?? (isPk(u?.id) ? text(u.id) : null), username } : null;
  }

  // A post (photo, video or carousel) or a story.
  function media(node) {
    const pk = pkOf(node);
    if (!pk) return null;
    const children = childrenOf(node);
    const items = children ? children.map(item).filter(Boolean) : [item(node)].filter(Boolean);
    if (!items.length) return null;
    const code = text(node.code ?? node.shortcode);
    return {
      pk,
      code: /^[A-Za-z0-9_-]{5,40}$/.test(code) ? code : null,
      user: userOf(node),
      taken: Number(node.taken_at ?? node.taken_at_timestamp) || 0,
      carousel: Boolean(children),
      story: node.product_type === 'story' || Boolean(node.expiring_at),
      items,
    };
  }

  function bestPicture(node) {
    const list = [];
    const add = (p, fallback) => p?.url && list.push({ url: text(p.url), width: Number(p.width) || fallback, height: Number(p.height) || fallback });
    add(node.hd_profile_pic_url_info, 1080);
    for (const p of node.hd_profile_pic_versions ?? []) add(p, 0);
    if (node.profile_pic_url_hd) add({ url: node.profile_pic_url_hd }, 320);
    if (node.profile_pic_url) add({ url: node.profile_pic_url }, 150);
    return sized(list)[0] ?? null;
  }

  function collect(json) {
    const found = { media: new Map(), reels: new Map(), users: new Map(), highlights: new Map() };
    const stack = [json];
    let seen = 0;
    while (stack.length && seen++ < 400000) {
      const node = stack.pop();
      if (!node || typeof node !== 'object') continue;
      if (Array.isArray(node)) {
        for (const child of node) if (child && typeof child === 'object') stack.push(child);
        continue;
      }
      let skip = null;
      if (isMedia(node)) {
        const m = media(node);
        if (m) {
          const known = found.media.get(m.pk);
          // The fuller copy wins: the same post can come once as a preview and once whole.
          if (!known || m.items.length >= known.items.length) found.media.set(m.pk, m);
          skip = 'carousel_media'; // its photos and videos are in it already
        }
      }
      if (typeof node.username === 'string' && /^[A-Za-z0-9._]{1,30}$/.test(node.username)) {
        const picture = bestPicture(node);
        const pk = pkOf(node);
        if (picture || pk) {
          const known = found.users.get(node.username);
          if (!known || (picture?.width ?? 0) > (known.picture?.width ?? 0)) {
            found.users.set(node.username, { username: node.username, pk: pk ?? known?.pk ?? null, picture: picture ?? known?.picture ?? null });
          }
        }
      }
      // A story reel (someone's current stories) or a highlight: an id and its items.
      const id = text(node.id);
      const isHighlight = /^highlight:\d{1,25}$/.test(id);
      if (Array.isArray(node.items) && node.items.length && (isHighlight || isPk(id) || node.reel_type)) {
        const reelId = isHighlight ? id : isPk(id) ? id : pkOf(node.user ?? {});
        const items = node.items.map((n) => (n && typeof n === 'object' ? media(n) : null)).filter(Boolean);
        if (reelId && items.length) {
          for (const m of items) found.media.set(m.pk, { ...m, story: true });
          found.reels.set(reelId, {
            id: reelId,
            user: userOf(node),
            title: isHighlight ? text(node.title).slice(0, 80) : '',
            items: items.map((m) => m.pk),
            count: Number(node.media_count) || items.length,
          });
          skip = 'items';
        }
      }
      if (isHighlight && typeof node.title === 'string') {
        const cover =
          node.cover_media?.cropped_image_version?.url ??
          node.cover_media_cropped_thumbnail?.url ??
          node.cover_media?.image_versions2?.candidates?.[0]?.url ??
          null;
        found.highlights.set(id, {
          id,
          title: node.title.slice(0, 80),
          count: Number(node.media_count) || null,
          cover: cover && isCdn(cover) ? text(cover) : null,
          owner: userOf(node)?.username ?? null,
        });
      }
      for (const [key, child] of Object.entries(node)) {
        if (key !== skip && child && typeof child === 'object') stack.push(child);
      }
    }
    const lists = Object.fromEntries(Object.entries(found).map(([key, map]) => [key, [...map.values()]]));
    if (!Object.values(lists).some((list) => list.length)) return false;
    answers++;
    post({ type: 'data', ...lists });
    return true;
  }

  // Worth parsing: it mentions media, a profile picture or a story.
  const MARKS = /image_versions2|video_versions|display_url|profile_pic_url|"highlight:|reels_media/;

  // Instagram's answers are JSON, sometimes behind "for (;;);", and sometimes several JSON objects
  // one per line (an answer that streams in parts).
  function read(body) {
    if (typeof body !== 'string' || !MARKS.test(body)) return false;
    const clean = body.replace(/^for \(;;\);/, '');
    try {
      return collect(JSON.parse(clean));
    } catch {
      // not one JSON object
    }
    let found = false;
    for (const line of clean.split('\n')) {
      if (!line.startsWith('{') || !MARKS.test(line)) continue;
      try {
        found = collect(JSON.parse(line)) || found;
      } catch {
        // not JSON
      }
    }
    return found;
  }

  // The JSON Instagram puts in the page itself, for what the page shows when it first opens. While the
  // page is still coming in, only half of it can be there, so it's read again when there's more.
  const readScripts = new WeakMap(); // script -> how much of it was read
  function readPageJson() {
    for (const script of document.querySelectorAll('script[type="application/json"]')) {
      const length = script.firstChild?.length ?? 0;
      if (readScripts.get(script) === length) continue;
      readScripts.set(script, length);
      try {
        read(script.textContent);
      } catch {
        // never get in Instagram's way
      }
    }
  }
  new MutationObserver(() => readPageJson()).observe(document, { childList: true, subtree: true });
  document.addEventListener('DOMContentLoaded', readPageJson);

  // ---------- listening in on what Instagram loads ----------

  const own = (url) => {
    try {
      return /(^|\.)instagram\.com$/.test(new URL(String(url), location.href).hostname);
    } catch {
      return false;
    }
  };

  // The headers Instagram's own page sends with its requests, for asking the same way.
  const HEADERS = ['x-ig-app-id', 'x-asbd-id', 'x-ig-www-claim', 'x-csrftoken'];
  const heard = {};
  function hear(name, value) {
    const key = text(name).toLowerCase();
    if (HEADERS.includes(key) && value) heard[key] = text(value).slice(0, 200);
  }

  // The last time Instagram's own page asked for highlights (opening one, or getting one ready): its
  // GraphQL request, which works the same for any highlight with the id swapped. Only a request that
  // loads them from the start: it has a list of them and no place to go on from. Never one that tells
  // Instagram something, like that a highlight was seen.
  const isHighlight = (v) => /^highlight:\d{6,25}$/.test(v);
  let highlightQuery = null; // { url, body, headers, variables }
  function noteQuery(url, body, headers) {
    const sent = typeof body === 'string' ? body : body instanceof URLSearchParams ? body.toString() : null;
    if (!sent || !/doc_id=/.test(sent)) return;
    const form = new URLSearchParams(sent);
    if (/mutation|seen/i.test(form.get('fb_api_req_friendly_name') ?? '')) return;
    let variables;
    try {
      variables = JSON.parse(form.get('variables'));
    } catch {
      return;
    }
    const lists = Object.values(variables ?? {}).some((v) => Array.isArray(v) && v.length && v.every(isHighlight));
    if (lists && !variables.after && !variables.before) highlightQuery = { url: String(url), body: sent, headers: { ...headers }, variables };
  }

  // That request, for one other highlight.
  function queryFor(id) {
    const swap = (v) => (isHighlight(v) ? id : Array.isArray(v) && v.length && v.every(isHighlight) ? [id] : v);
    const form = new URLSearchParams(highlightQuery.body);
    form.set('variables', JSON.stringify(Object.fromEntries(Object.entries(highlightQuery.variables).map(([name, v]) => [name, swap(v)]))));
    return form.toString();
  }

  const { open, setRequestHeader, send: sendXhr } = XMLHttpRequest.prototype;
  const xhrs = new WeakMap(); // request -> { url, headers }
  XMLHttpRequest.prototype.send = function (body) {
    try {
      const sent = xhrs.get(this);
      if (sent) noteQuery(sent.url, body, sent.headers);
    } catch {
      // never get in Instagram's way
    }
    return sendXhr.apply(this, arguments);
  };
  XMLHttpRequest.prototype.open = function (method, url) {
    if (own(url)) xhrs.set(this, { url, headers: {} });
    if (own(url)) {
      this.addEventListener('load', () => {
        try {
          if (this.responseType === '' || this.responseType === 'text') read(this.responseText);
          else if (this.responseType === 'json') collect(this.response);
        } catch {
          // never get in Instagram's way
        }
      });
    }
    return open.apply(this, arguments);
  };
  XMLHttpRequest.prototype.setRequestHeader = function (name, value) {
    try {
      hear(name, value);
      const sent = xhrs.get(this);
      if (sent) sent.headers[String(name)] = String(value);
    } catch {
      // ignore
    }
    return setRequestHeader.apply(this, arguments);
  };

  const pageFetch = window.fetch;
  window.fetch = function (input, init) {
    const answer = pageFetch.apply(this, arguments);
    try {
      const url = input?.url ?? input;
      if (own(url)) {
        const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
        headers.forEach((value, name) => hear(name, value));
        noteQuery(url, init?.body, Object.fromEntries(headers));
        answer
          .then((res) => (/json|javascript|text\/plain/.test(res.headers.get('content-type') ?? '') ? res.clone().text() : null))
          .then(read)
          .catch(() => {});
      }
    } catch {
      // never get in Instagram's way
    }
    return answer;
  };

  // ---------- asking Instagram for what the page hasn't loaded ----------

  function appId() {
    if (heard['x-ig-app-id']) return heard['x-ig-app-id'];
    for (const script of document.querySelectorAll('script:not([src])')) {
      const found = script.textContent.match(/"(?:APP_ID|appId|X-IG-App-ID)"\s*:\s*"(\d{6,20})"/);
      if (found) return (heard['x-ig-app-id'] = found[1]);
    }
    return '936619743392459'; // Instagram's web app
  }

  function addresses(what, value) {
    const v = text(value);
    if (what === 'media' && isPk(v)) return [`/api/v1/media/${v}/info/`];
    if (what === 'reel' && /^(\d{1,25}|highlight:\d{1,25})$/.test(v)) {
      const api = `/api/v1/feed/reels_media/?reel_ids=`;
      return v.startsWith('highlight:') ? [api + encodeURIComponent(v), api + v] : [api + v];
    }
    if (what === 'profile' && /^[A-Za-z0-9._]{1,30}$/.test(v)) return [`/api/v1/users/web_profile_info/?username=${v}`];
    if (what === 'user' && isPk(v)) return [`/api/v1/users/${v}/info/`];
    if (what === 'highlights' && isPk(v)) return [`/api/v1/highlights/${v}/highlights_tray/`];
    return [];
  }

  function apiHeaders() {
    const headers = { 'X-IG-App-ID': appId(), 'X-Requested-With': 'XMLHttpRequest' };
    if (heard['x-asbd-id']) headers['X-ASBD-ID'] = heard['x-asbd-id'];
    const csrf = heard['x-csrftoken'] ?? document.cookie.match(/(?:^|;\s*)csrftoken=([^;]+)/)?.[1];
    if (csrf) headers['X-CSRFToken'] = csrf;
    const claim = heard['x-ig-www-claim'] ?? sessionStorage.getItem('www-claim-v2');
    if (claim) headers['X-IG-WWW-Claim'] = claim;
    return headers;
  }

  // One try: did Instagram answer with something to save? Returns the status, or "empty".
  async function attempt(url, options) {
    try {
      const res = await pageFetch.call(window, url, { credentials: 'include', ...options });
      if (!res.ok) return { ok: false, said: String(res.status) };
      return read(await res.text()) ? { ok: true, said: String(res.status) } : { ok: false, said: 'empty' };
    } catch {
      return { ok: false, said: 'failed' }; // offline, or blocked
    }
  }

  window.addEventListener('message', async (e) => {
    if (e.source !== window || e.origin !== location.origin) return;
    const msg = e.data;
    if (msg?.[TAG] === 'ping') return post({ type: 'pong', answers, heard: Object.keys(heard), highlightQuery: Boolean(highlightQuery) });
    if (msg?.[TAG] !== 'ask') return;
    const tried = [];
    let ok = false;
    // A highlight the way Instagram's own page asks, once it has: the other way is mostly refused (500).
    if (highlightQuery && isHighlight(msg.value)) {
      const headers = { ...highlightQuery.headers, 'Content-Type': 'application/x-www-form-urlencoded' };
      const result = await attempt(highlightQuery.url, { method: 'POST', headers, body: queryFor(msg.value) });
      tried.push(`graphql ${result.said}`);
      ok = result.ok;
    }
    for (const url of ok ? [] : addresses(msg.what, msg.value)) {
      const result = await attempt(url, { headers: apiHeaders() });
      tried.push(`api ${result.said}`);
      if ((ok = result.ok)) break;
    }
    post({ type: 'answer', id: msg.id, ok, status: tried.join(', ') || 'nothing to ask' });
  });

  readPageJson();
})();
