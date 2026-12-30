// Puts a video's picture and its sound, which Instagram's sharpest versions come in as two files, into
// one ordinary MP4. Nothing is encoded again, so nothing is lost and it takes no time: the pictures and
// the sound are copied as they are, and only the table of contents (the "moov" box) is written anew.
//
// What comes in is fragmented MP4 (ISO/IEC 14496-12): a "moov" that says what kind of track it is, then
// "moof" boxes that each list the samples (frames) in the "mdat" after them. What goes out has the one
// list of all samples at its start, which every player understands.

const CHUNK_SECONDS = 0.5; // picture and sound take turns this often, so players needn't jump around
const MOVIE_SCALE = 1000;

// ---------- reading ----------

// The boxes between two places: { type, start, body, end }.
function boxes(view, from, to) {
  const list = [];
  for (let at = from; at + 8 <= to; ) {
    let size = view.getUint32(at);
    let head = 8;
    if (size === 1) {
      size = Number(view.getBigUint64(at + 8));
      head = 16;
    } else if (size === 0) size = to - at;
    if (size < head || at + size > to) break;
    const type = String.fromCharCode(...[4, 5, 6, 7].map((i) => view.getUint8(at + i)));
    list.push({ type, start: at, body: at + head, end: at + size });
    at += size;
  }
  return list;
}

const unreadable = () => new Error("This version couldn't be put together. Save another size instead.");

function readTrack(buffer) {
  const view = new DataView(buffer);
  const bytes = new Uint8Array(buffer);
  const inside = (box, type, skip = 0) => box && boxes(view, box.body + skip, box.end).find((b) => b.type === type);
  const copy = (box) => box && bytes.slice(box.start, box.end);
  const top = boxes(view, 0, buffer.byteLength);

  const moov = top.find((b) => b.type === 'moov');
  const trak = inside(moov, 'trak');
  const mdia = inside(trak, 'mdia');
  const minf = inside(mdia, 'minf');
  const [mvhd, tkhd, mdhd] = [inside(moov, 'mvhd'), inside(trak, 'tkhd'), inside(mdia, 'mdhd')];
  const stsd = inside(inside(minf, 'stbl'), 'stsd');
  if (!mvhd || !tkhd || !mdhd || !stsd) throw unreadable();

  const wide = (box) => view.getUint8(box.body) === 1; // version 1 has 64-bit times
  const movieScale = view.getUint32(mvhd.body + (wide(mvhd) ? 20 : 12));
  const scale = view.getUint32(mdhd.body + (wide(mdhd) ? 20 : 12));
  const language = view.getUint16(mdhd.body + (wide(mdhd) ? 32 : 20));
  const shape = bytes.slice(tkhd.end - 44, tkhd.end); // how it's turned, its width and its height

  // Where in the track playing starts, and after how much of a wait.
  let skipped = 0;
  let wait = 0;
  const elst = inside(inside(trak, 'edts'), 'elst');
  if (elst) {
    const long = wide(elst);
    for (let i = 0, at = elst.body + 8; i < view.getUint32(elst.body + 4); i++, at += long ? 20 : 12) {
      const start = long ? Number(view.getBigInt64(at + 8)) : view.getInt32(at + 4);
      if (start >= 0) {
        skipped = start;
        break;
      }
      wait += (long ? Number(view.getBigUint64(at)) : view.getUint32(at)) / movieScale;
    }
  }

  const trex = inside(inside(moov, 'mvex'), 'trex');
  const usual = trex ? [12, 16, 20].map((i) => view.getUint32(trex.body + i)) : [0, 0, 0]; // duration, size, flags

  const samples = []; // { at, size, duration, shift, key }
  let first = null;
  let time = 0;
  for (const moof of top) {
    if (moof.type !== 'moof') continue;
    const traf = inside(moof, 'traf');
    const tfhd = inside(traf, 'tfhd');
    if (!tfhd) throw unreadable();
    const has = view.getUint32(tfhd.body) & 0xffffff;
    let at = tfhd.body + 8;
    let base = moof.start;
    if (has & 0x1) {
      base = Number(view.getBigUint64(at));
      at += 8;
    }
    if (has & 0x2) at += 4;
    const [duration, size, flags] = [0x8, 0x10, 0x20].map((bit, i) => {
      if (!(has & bit)) return usual[i];
      at += 4;
      return view.getUint32(at - 4);
    });

    const tfdt = inside(traf, 'tfdt');
    const from = tfdt ? (wide(tfdt) ? Number(view.getBigUint64(tfdt.body + 4)) : view.getUint32(tfdt.body + 4)) : time;
    if (first === null) first = from;
    // A gap between two fragments: what showed last stays that much longer.
    else if (from > time) samples.at(-1).duration += from - time;
    time = Math.max(time, from);

    let data = base;
    for (const trun of boxes(view, traf.body, traf.end)) {
      if (trun.type !== 'trun') continue;
      const says = view.getUint32(trun.body) & 0xffffff;
      const signed = wide(trun);
      const count = view.getUint32(trun.body + 4);
      let p = trun.body + 8;
      const next = () => view.getUint32((p += 4) - 4);
      if (says & 0x1) {
        data = base + view.getInt32(p);
        p += 4;
      }
      const firstFlags = says & 0x4 ? next() : null;
      for (let i = 0; i < count; i++) {
        const sample = { at: data, size, duration, shift: 0, key: true };
        if (says & 0x100) sample.duration = next();
        if (says & 0x200) sample.size = next();
        let own = says & 0x400 ? next() : flags;
        if (i === 0 && firstFlags !== null) own = firstFlags;
        sample.key = !(own & 0x10000);
        if (says & 0x800) sample.shift = signed ? next() | 0 : next();
        if (data + sample.size > buffer.byteLength) throw unreadable();
        samples.push(sample);
        data += sample.size;
        time += sample.duration;
      }
    }
  }
  if (!samples.length || !scale) throw unreadable();

  // Frames aren't always stored in the order they show: each has a shift from the one to the other. Not
  // every player takes negative ones, so then all of them move up, and the start with them.
  const lift = -Math.min(0, ...new Set(samples.map((s) => s.shift)));
  let start = skipped - first + lift; // counted from the first sample, as the new file does
  let [length, begin, end] = [0, Infinity, 0]; // of the data, and of what shows
  for (const s of samples) {
    s.shift += lift;
    begin = Math.min(begin, length + s.shift);
    end = Math.max(end, length + s.shift + s.duration);
    length += s.duration;
  }
  if (begin > start) {
    wait += (begin - start) / scale; // nothing to show until then
    start = begin;
  }
  const media = minf && boxes(view, minf.body, minf.end).find((b) => b.type === 'vmhd' || b.type === 'smhd');
  return {
    bytes, samples, scale, language, shape,
    start, wait, length,
    plays: (end - start) / scale,
    sound: media?.type === 'smhd',
    parts: { hdlr: copy(inside(mdia, 'hdlr')), media: copy(media), dinf: copy(inside(minf, 'dinf')), stsd: copy(stsd) },
  };
}

// ---------- writing ----------

function join(parts) {
  const all = new Uint8Array(parts.reduce((sum, p) => sum + p.length, 0));
  let at = 0;
  for (const p of parts) {
    all.set(p, at);
    at += p.length;
  }
  return all;
}

const u32 = (...numbers) => {
  const out = new DataView(new ArrayBuffer(numbers.length * 4));
  numbers.forEach((n, i) => out.setUint32(i * 4, n)); // a negative number comes out as its two's complement
  return new Uint8Array(out.buffer);
};
const u16 = (...numbers) => new Uint8Array(numbers.flatMap((n) => [(n >> 8) & 255, n & 255]));
const letters = (text) => new TextEncoder().encode(text);
const box = (type, ...parts) => {
  const body = join(parts);
  return join([u32(body.length + 8), letters(type), body]);
};
const table = (type, version, rows) => box(type, u32(version << 24, rows.length), u32(...rows.flat()));

// Equal neighbours once, with how many there are.
function runs(values) {
  const rows = [];
  for (const value of values) {
    if (rows.at(-1)?.[1] === value) rows.at(-1)[0]++;
    else rows.push([1, value]);
  }
  return rows;
}

function writeTrack(track, id, far) {
  const { samples, chunks, scale, parts } = track;
  const plays = Math.ceil(track.plays * MOVIE_SCALE);
  const waits = Math.round(track.wait * MOVIE_SCALE);
  const edits = [...(waits ? [[waits, -1, 0x10000]] : []), [plays, track.start, 0x10000]];
  const per = []; // [first chunk with so many samples, how many, 1]
  chunks.forEach((c, i) => per.at(-1)?.[1] !== c.count && per.push([i + 1, c.count, 1]));
  const shifts = samples.some((s) => s.shift);

  return box('trak',
    box('tkhd', u32(7, 0, 0, id, 0, waits + plays, 0, 0), u16(0, 0, track.sound ? 0x100 : 0, 0), track.shape),
    box('edts', table('elst', 0, edits)),
    box('mdia',
      box('mdhd', u32(0, 0, 0, scale, track.length), u16(track.language, 0)),
      parts.hdlr,
      box('minf',
        parts.media,
        parts.dinf ?? box('dinf', box('dref', u32(0, 1), box('url ', u32(1)))),
        box('stbl',
          parts.stsd,
          table('stts', 0, runs(samples.map((s) => s.duration))),
          ...(shifts ? [table('ctts', 0, runs(samples.map((s) => s.shift)))] : []),
          ...(samples.every((s) => s.key) ? [] : [table('stss', 0, samples.flatMap((s, i) => (s.key ? [[i + 1]] : [])))]),
          table('stsc', 0, per),
          box('stsz', u32(0, 0, samples.length), u32(...samples.map((s) => s.size))),
          far
            ? table('co64', 0, chunks.map((c) => [Math.floor(c.place / 2 ** 32), c.place % 2 ** 32]))
            : table('stco', 0, chunks.map((c) => [c.place])),
        ),
      ),
    ),
  );
}

// The files as ArrayBuffers (`sound` may be null) in, the new MP4 as a list of parts for a Blob out.
export function joinTracks(picture, sound) {
  const tracks = [picture, sound].filter(Boolean).map(readTrack);
  const least = Math.min(...tracks.map((t) => t.wait));
  for (const track of tracks) track.wait -= least; // only how they wait for each other matters

  // Each track in pieces of about half a second, and then all of them in the order they play.
  const order = [];
  for (const track of tracks) {
    track.chunks = [];
    let time = 0;
    for (const s of track.samples) {
      const last = track.chunks.at(-1);
      if (last && time - last.from < CHUNK_SECONDS * track.scale) {
        last.count++;
        last.size += s.size;
        last.samples.push(s);
      } else track.chunks.push({ track, from: time, count: 1, size: s.size, samples: [s], place: 0 });
      time += s.duration;
    }
    order.push(...track.chunks);
  }
  order.sort((a, b) => a.from / a.track.scale - b.from / b.track.scale);

  const size = order.reduce((sum, c) => sum + c.size, 0);
  const far = size > 0xf0000000; // past 4 GB, places need 64 bits
  const ftyp = box('ftyp', letters('isom'), u32(512), letters('isomiso2mp41'));
  const moov = () =>
    box('moov',
      box('mvhd',
        u32(0, 0, 0, MOVIE_SCALE, Math.max(...tracks.map((t) => Math.round(t.wait * MOVIE_SCALE) + Math.ceil(t.plays * MOVIE_SCALE))), 0x10000),
        u16(0x100, 0), u32(0, 0),
        u32(0x10000, 0, 0, 0, 0x10000, 0, 0, 0, 0x40000000), // unturned
        u32(0, 0, 0, 0, 0, 0, tracks.length + 1)),
      ...tracks.map((t, i) => writeTrack(t, i + 1, far)));
  const mdat = far
    ? join([u32(1), letters('mdat'), u32(Math.floor((size + 16) / 2 ** 32), (size + 16) % 2 ** 32)])
    : join([u32(size + 8), letters('mdat')]);
  // The places depend on how long the table itself is, which doesn't depend on them: once to measure.
  let place = ftyp.length + moov().length + mdat.length;
  for (const chunk of order) {
    chunk.place = place;
    place += chunk.size;
  }

  const parts = [ftyp, moov(), mdat];
  for (const { track, samples } of order) {
    // Samples that lie one after the other go as one piece.
    let [from, to] = [samples[0].at, samples[0].at];
    for (const s of samples) {
      if (s.at !== to) {
        parts.push(track.bytes.subarray(from, to));
        from = s.at;
      }
      to = s.at + s.size;
    }
    parts.push(track.bytes.subarray(from, to));
  }
  return parts;
}
