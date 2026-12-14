// The MP3 encoding, off the page's own thread. Each message gets one answer.
import { Mp3Encoder } from './vendor/lamejs.js';

const KBPS = 192;
const BLOCK = 1152; // samples in an MP3 frame

const toInt16 = (samples) => {
  const out = new Int16Array(samples.length);
  for (let i = 0; i < samples.length; i++) out[i] = Math.max(-1, Math.min(1, samples[i])) * 32767;
  return out;
};

function mp3({ channels, rate }) {
  const encoder = new Mp3Encoder(channels.length, rate, KBPS);
  const total = channels[0].length;
  const parts = [];
  for (let at = 0, block = 0; at < total; at += BLOCK, block++) {
    const [left, right] = channels.map((c) => toInt16(c.subarray(at, at + BLOCK)));
    const bytes = right ? encoder.encodeBuffer(left, right) : encoder.encodeBuffer(left);
    if (bytes.length) parts.push(new Uint8Array(bytes));
    if (block % 100 === 0) postMessage({ type: 'progress', part: at / total });
  }
  const last = encoder.flush();
  if (last.length) parts.push(new Uint8Array(last));
  return parts;
}

const DO = { mp3 };

onmessage = ({ data }) => {
  try {
    postMessage({ type: 'result', result: DO[data.type](data) });
  } catch (err) {
    postMessage({ type: 'error', message: `Encoding failed: ${err?.message ?? err}` });
  }
};
