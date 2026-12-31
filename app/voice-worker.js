// Makes the speech away from the page, so the page never freezes while a sentence is made.
// Message in: {id, text}. Message out: {id, audio (Float32Array), rate} or {id, error}.
let model;
const load = () => model ??= import('../kokoro/kokoro.web.js')
  .then(({ KokoroTTS }) => KokoroTTS.from_pretrained('voice', { dtype: 'q8', device: 'wasm',
    // how far the first-time download has got, so the page can show it
    progress_callback: p => { if (p.status === 'progress' && /onnx/.test(p.file)) postMessage({ progress: Math.floor(p.progress) }); else if (p.status === 'ready') postMessage({ progress: 100 }); } }))
  .catch(e => { model = undefined; throw e; });
onmessage = async ({ data: { id, text } }) => {
  try {
    const out = await (await load()).generate(text, { voice: 'af_heart' }); // the only voice on the website
    postMessage({ id, audio: out.audio, rate: out.sampling_rate }, [out.audio.buffer]);
  } catch (e) {
    postMessage({ id, error: String(e?.stack || e) });
  }
};
