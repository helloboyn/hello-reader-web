// Stands in for the server's /speak on the public website: the natural English voices (Kokoro),
// made inside this browser by kokoro-js. The text never leaves this computer.
// Other languages answer 503, which the app shows as "updating soon".
// The voice files are served by this website (voice/), so nothing is fetched from Hugging Face.
// The voice itself runs in voice-worker.js, so the page stays responsive.
let worker, asked = 0;
const waiting = new Map();
// Speed check: how long this computer takes to make a sentence, against how long it lasts.
// Slower than speech means pauses between sentences, so the page says so, with the likely reason.
let checks = 0, told = false;
function check(seconds, lasts) {
  if (++checks < 2 || told || lasts < 1) return; // the first sentence includes loading the voice
  const ratio = seconds / lasts;
  globalThis.voiceSpeed = { ratio: +ratio.toFixed(2), cores: navigator.hardwareConcurrency, isolated: self.crossOriginIsolated };
  if (ratio < 0.9) return;
  told = true;
  const m = document.getElementById('message');
  if (m) { m.hidden = false; m.textContent = `This computer makes the voice ${ratio.toFixed(1)}× slower than it is spoken, so there will be pauses` +
    (self.crossOriginIsolated ? '. For reading without pauses, choose “Browser voice” in the voice menu.' : '. Reload the page once: the voice may not be using all processor cores yet.') +
    ` (cores: ${navigator.hardwareConcurrency}, full speed: ${self.crossOriginIsolated ? 'on' : 'off'})`; }
}
function show(percent) { // the first time, the voice is downloaded: say how far it has got
  const s = document.getElementById('status');
  if (s) s.textContent = percent < 100 ? `Downloading the voice, first time only: ${percent}%` : 'Starting the voice…';
}
function make(text) {
  worker ??= Object.assign(new Worker(new URL('./voice-worker.js?v=6e8daaf4', import.meta.url), { type: 'module' }), {
    onmessage: ({ data }) => {
      if ('progress' in data) return show(data.progress);
      const w = waiting.get(data.id); if (!w) return; waiting.delete(data.id); data.error ? w.no(new Error(data.error)) : w.yes(data); },
    // A broken worker is closed, and the next sentence starts a fresh one.
    onerror: e => { e.preventDefault?.(); worker?.terminate(); worker = undefined; for (const w of waiting.values()) w.no(new Error(e.message || 'voice worker failed')); waiting.clear(); },
  });
  const id = ++asked;
  return new Promise((yes, no) => { waiting.set(id, { yes, no }); worker.postMessage({ id, text }); });
}
let queue = Promise.resolve(); // one sentence at a time, so the one being read comes first
let latest = 0; // the app's newest "turn": jumping to another sentence starts a new one
const stale = Symbol('stale');
const PAUSE = 0.28; // seconds of silence after each sentence, as on the server

// turn: the app's turn when it asked. Sentences asked for in an older turn, and not yet begun,
// are dropped, so that after a jump the new sentence does not wait behind ones nobody needs.
export async function speak(_, { body, turn = latest }) {
  const { words, voice } = JSON.parse(body);
  if (!/^[ab][fm]_/.test(voice)) return new Response('', { status: 503 });
  latest = Math.max(latest, turn);
  const job = queue.then(async () => {
    if (turn < latest) throw stale;
    const began = performance.now(), made = await make(words.join(' '));
    check((performance.now() - began) / 1000, made.audio.length / made.rate);
    return made;
  });
  queue = job.catch(() => {});
  let out;
  try { out = await job; } catch (e) {
    if (e === stale) return new Response('', { status: 409 });
    console.error('Hello Reader voice:', e); globalThis.voiceError = String(e?.stack || e);
    return new Response('', { status: 500 });
  }
  const a = out.audio, rate = out.rate, loud = 0.02;
  let first = 0, last = a.length - 1;
  while (first < last && Math.abs(a[first]) < loud) first++;
  while (last > first && Math.abs(a[last]) < loud) last--;
  // Each word takes time in proportion to its letters, plus a little for the gap after it.
  const sizes = words.map(w => w.replace(/[^\p{L}\p{N}]/gu, '').length + 2), total = sizes.reduce((x, y) => x + y, 0);
  let done = 0;
  const starts = sizes.map(n => { const t = (first + (last - first) * done / total) / rate; done += n; return Math.round(t * 100) / 100; });
  return new Response(wav(a, rate), { headers: { 'Content-Type': 'audio/wav', 'X-Word-Starts': JSON.stringify(starts) } });
}

function wav(samples, rate) {
  const n = samples.length + Math.round(rate * PAUSE), buf = new ArrayBuffer(44 + n * 2), v = new DataView(buf);
  const text = (at, s) => [...s].forEach((c, i) => v.setUint8(at + i, c.charCodeAt(0)));
  text(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); text(8, 'WAVEfmt '); v.setUint32(16, 16, true);
  v.setUint16(20, 1, true); v.setUint16(22, 1, true); v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true);
  v.setUint16(32, 2, true); v.setUint16(34, 16, true); text(36, 'data'); v.setUint32(40, n * 2, true);
  const out = new Int16Array(buf, 44, samples.length); // the silence after it is already zero
  for (let i = 0; i < samples.length; i++) { const s = samples[i]; out[i] = (s < -1 ? -1 : s > 1 ? 1 : s) * 32767; }
  return new Blob([buf], { type: 'audio/wav' });
}
