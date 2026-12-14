// Makes an MP3 from a video on Instagram, on this computer. Runs in a page (see background.js); the
// encoding itself is in encode-worker.js.
const MP3_MINUTES = 20; // the whole sound is held in memory while it's encoded
const MP3_RATE = 44100;

export async function convert(job, progress, signal) {
  if (job.seconds > MP3_MINUTES * 60) {
    throw new Error(`MP3s can be made of videos up to ${MP3_MINUTES} minutes. Save the MP4 instead.`);
  }
  const video = await load(job.url, (part) => progress(part * 0.25), signal);
  return toMp3(video, (part) => progress(0.25 + part * 0.75), signal);
}

async function load(url, progress, signal) {
  const res = await fetch(url, { signal, credentials: 'omit' });
  if (!res.ok) throw new Error(`Instagram didn't hand over the video (${res.status}). Reload the page and try again.`);
  const total = Number(res.headers.get('content-length')) || 0;
  const parts = [];
  let got = 0;
  for (const reader = res.body.getReader(); ; ) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value);
    got += value.length;
    if (total) progress(Math.min(1, got / total));
  }
  return new Blob(parts, { type: 'video/mp4' });
}

// A worker whose messages are answered one at a time.
function startWorker(signal) {
  const worker = new Worker(new URL('./encode-worker.js', import.meta.url), { type: 'module' });
  let waiting = null;
  const fail = (err) => {
    worker.terminate();
    waiting?.reject(err);
    waiting = null;
  };
  const abort = () => fail(new DOMException('Cancelled', 'AbortError'));
  signal.addEventListener('abort', abort);
  worker.onmessage = ({ data }) => {
    if (data.type === 'progress') return waiting?.progress?.(data.part);
    const { resolve, reject } = waiting ?? {};
    waiting = null;
    if (data.type === 'error') reject?.(new Error(data.message));
    else resolve?.(data.result);
  };
  worker.onerror = (e) => fail(new Error(e.message || 'The encoder stopped.'));
  return {
    ask(message, transfer = [], progress = null) {
      signal.throwIfAborted();
      return new Promise((resolve, reject) => {
        waiting = { resolve, reject, progress };
        worker.postMessage(message, transfer);
      });
    },
    stop() {
      signal.removeEventListener('abort', abort);
      worker.terminate();
    },
  };
}

async function toMp3(video, progress, signal) {
  let sound;
  try {
    sound = await new OfflineAudioContext(2, 1, MP3_RATE).decodeAudioData(await video.arrayBuffer());
  } catch {
    throw new Error("This video has no sound, or it couldn't be read.");
  }
  signal.throwIfAborted();
  if (sound.length === 0) throw new Error('This video has no sound.');
  // Copies, so that they can be handed over to the worker.
  const channels = Array.from({ length: Math.min(2, sound.numberOfChannels) }, (_, i) => sound.getChannelData(i).slice());
  const worker = startWorker(signal);
  try {
    const parts = await worker.ask({ type: 'mp3', channels, rate: MP3_RATE }, channels.map((c) => c.buffer), progress);
    return new Blob(parts, { type: 'audio/mpeg' });
  } finally {
    worker.stop();
  }
}
