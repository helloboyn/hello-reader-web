// Stands in for the server's /speak on the public website: the natural English voices (Kokoro),
// made inside this browser by kokoro-js. The text never leaves this computer.
// Other languages answer 503, which the app shows as "updating soon".
// The voice files are served by this website (voice/), so nothing is fetched from Hugging Face.
let model;
const load = () => model ??= import('../kokoro/kokoro.web.js')
  .then(({ KokoroTTS }) => KokoroTTS.from_pretrained('voice', { dtype: 'q8', device: 'wasm' }))
  .catch(e => { model = undefined; throw e; });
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
    return (await load()).generate(words.join(' '), { voice: 'af_heart' }); // the only voice on the website
  });
  queue = job.catch(() => {});
  let out;
  try { out = await job; } catch (e) {
    if (e === stale) return new Response('', { status: 409 });
    console.error('Hello Reader voice:', e); globalThis.voiceError = String(e?.stack || e);
    return new Response('', { status: 500 });
  }
  const a = out.audio, rate = out.sampling_rate, loud = 0.02;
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
  samples.forEach((s, i) => v.setInt16(44 + i * 2, Math.max(-1, Math.min(1, s)) * 32767, true));
  return new Blob([buf], { type: 'audio/wav' });
}
