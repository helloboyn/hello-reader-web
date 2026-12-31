// Reads English papers and text aloud inside the browser. PDFs are opened here and never uploaded.
// The natural voice is Kokoro, run in the browser by kokoro-js; the browser's own voice is the fallback.
import { toSentences, textSentences } from './text.js';
const $ = id => document.getElementById(id);
const box = $('tryText'), show = $('tryShow'), sheets = $('tryPages'), go = $('tryGo'), say = window.speechSynthesis;
let kind = 'text', sentences = [], at = 0, playing = false, run = 0, pdf = null, pages = [], opening = 0, watcher = null, pdfjs = null;
let spoken; // kept so that Chrome does not throw the sentence away halfway

// ---------- the natural voice ----------
// The model is downloaded once from Hugging Face and kept by the browser. Text never leaves this computer.
const player = new Audio(), clips = new Map();
let model = null, ready = false, broken = false, starts = [], ticking = 0;
const natural = () => !broken && $('tryVoice').value !== 'browser';
function load() {
  model ??= import('./kokoro/kokoro.web.js')
    .then(({ KokoroTTS }) => KokoroTTS.from_pretrained('onnx-community/Kokoro-82M-v1.0-ONNX', { dtype: 'q8', device: 'wasm' }))
    .then(tts => { ready = true; return tts; });
  model.catch(() => { broken = true; });
  return model;
}
function clip(i) { // sentence i as a sound, with an estimate of when each word starts
  const key = i + ' ' + $('tryVoice').value;
  if (!clips.has(key)) {
    const s = sentences[i], text = s.words.map(w => w.say).join(' ');
    const made = load().then(tts => tts.generate(text, { voice: $('tryVoice').value })).then(out => {
      const a = out.audio, rate = out.sampling_rate, loud = 0.02;
      let first = 0, last = a.length - 1;
      while (first < last && Math.abs(a[first]) < loud) first++;
      while (last > first && Math.abs(a[last]) < loud) last--;
      // Words take time in proportion to their letters, plus a little for the gap after each.
      const sizes = s.words.map(w => w.say.replace(/[^\p{L}\p{N}]/gu, '').length + 2), total = sizes.reduce((x, y) => x + y, 0);
      let done = 0;
      const times = sizes.map(n => { const t = (first + (last - first) * done / total) / rate; done += n; return t; });
      return { url: URL.createObjectURL(out.toBlob()), times };
    });
    made.catch(() => clips.delete(key));
    clips.set(key, made);
  }
  return clips.get(key);
}
function forget() { for (const c of clips.values()) c.then(x => URL.revokeObjectURL(x.url), () => {}); clips.clear(); }
async function speakNatural(mine) {
  const s = sentences[at];
  paint();
  let slow = setTimeout(() => { if (mine === run) note(!ready ? 'Downloading the natural voice (about 90 MB, only the first time)…' : 'Preparing the voice…'); }, 300);
  try {
    const c = await clip(at);
    if (mine !== run) return;
    clearTimeout(slow); note('');
    player.src = c.url; starts = c.times; player.playbackRate = Number($('tryRate').value);
    await player.play();
    for (let k = step(at + 1, 1), n = 0; n < 2 && sentences[k]; n++, k = step(k + 1, 1)) clip(k).catch(() => {}); // the next ones, so there is no gap
  } catch (e) {
    clearTimeout(slow);
    if (mine !== run || e.name === 'AbortError') return;
    if (e.name === 'NotAllowedError') { stop(); return note('Press Read aloud to start.'); }
    broken = true; note('The natural voice could not run in this browser, so its own voice is used.');
    speak();
  }
}
function tick() {
  if (!playing || player.paused) return;
  let w = starts.length - 1; while (w > 0 && starts[w] > player.currentTime) w--;
  paint(w);
  ticking = requestAnimationFrame(tick);
}
player.onplaying = () => { cancelAnimationFrame(ticking); tick(); };
player.onended = () => {
  if (!playing) return;
  const next = step(at + 1, 1);
  if (next >= sentences.length) { at = step(0, 1); stop(); return; }
  at = next; speak();
};

const note = text => { $('tryNote').textContent = text || ''; };
const skipped = i => sentences[i]?.ref; // the reference list
function step(i, by) { while (sentences[i] && skipped(i)) i += by; return i; }

// ---------- papers kept in this browser ----------
// Everyone is a guest: papers and places are kept in this browser's own storage, and nowhere else.
const KEEP = 10;
let paper = null, saveTimer;
const base = new Promise((yes, no) => {
  const ask = indexedDB.open('hello-reader', 1);
  ask.onupgradeneeded = () => ask.result.createObjectStore('papers', { keyPath: 'id' });
  ask.onsuccess = () => yes(ask.result); ask.onerror = () => no(ask.error);
});
base.catch(() => {}); // private windows may not allow it; reading still works
async function papers(mode, act) {
  const work = (await base).transaction('papers', mode), ask = act(work.objectStore('papers'));
  return new Promise((yes, no) => { work.oncomplete = () => yes(ask?.result); work.onerror = work.onabort = () => no(work.error); });
}
async function keep() {
  clearTimeout(saveTimer);
  if (paper) await papers('readwrite', s => s.put(paper));
}
function remember() { // the place, a moment after it changes
  if (kind !== 'pdf' || !paper) return;
  paper.at = at; clearTimeout(saveTimer); saveTimer = setTimeout(() => keep().catch(() => {}), 800);
}
async function list() {
  const all = (await papers('readonly', s => s.getAll())).sort((a, b) => b.opened - a.opened);
  for (const old of all.splice(KEEP)) await papers('readwrite', s => s.delete(old.id));
  $('tryKept').hidden = !all.length;
  $('tryList').replaceChildren(...all.map(p => {
    const row = document.createElement('li'), name = document.createElement('button'), gone = document.createElement('button');
    name.textContent = p.name; name.onclick = () => open(p.file, p);
    gone.textContent = 'Remove'; gone.ariaLabel = 'Remove ' + p.name;
    gone.onclick = async () => { if (paper?.id === p.id) { paper = null; clearTimeout(saveTimer); } await papers('readwrite', s => s.delete(p.id)); list(); };
    row.append(name, gone);
    return row;
  }));
}

// ---------- the voice ----------
function voice() {
  const all = say.getVoices().filter(v => /^en/i.test(v.lang));
  const here = all.filter(v => v.localService); // these speak without sending the words anywhere
  const from = here.length ? here : all;
  return from.find(v => /natural|neural|enhanced|premium|samantha|daniel/i.test(v.name)) || from.find(v => v.default) || from[0];
}
function speak() {
  const mine = ++run, s = sentences[at];
  say?.cancel(); player.pause();
  if (!s) return stop();
  if (natural()) return speakNatural(mine);
  if (!say) { stop(); return note('This browser cannot speak. Try Chrome, Edge or Safari.'); }
  const starts = []; let text = '';
  for (const w of s.words) { starts.push(text.length); text += w.say + ' '; }
  const u = spoken = new SpeechSynthesisUtterance(text), v = voice();
  u.lang = v?.lang || 'en-US'; u.voice = v || null; u.rate = Number($('tryRate').value);
  note(v && !v.localService ? 'This browser makes its voice online, so the words being read are sent to the browser’s maker.' : '');
  paint();
  u.onboundary = e => {
    if (mine !== run || e.name && e.name !== 'word') return;
    let w = starts.length - 1; while (w > 0 && starts[w] > e.charIndex) w--;
    paint(w);
  };
  u.onend = () => {
    if (mine !== run) return;
    const next = step(at + 1, 1);
    if (next >= sentences.length) { at = step(0, 1); stop(); return; }
    at = next; speak();
  };
  u.onerror = e => { if (mine === run) { stop(); note('The browser’s voice stopped (' + e.error + '). Press Read aloud to try again.'); } };
  say.speak(u);
}
function button() { go.textContent = playing ? 'Pause' : 'Read aloud'; $('tryBack').disabled = $('tryNext').disabled = !sentences.length; }
function stop() {
  run++; playing = false; say?.cancel(); player.pause(); cancelAnimationFrame(ticking); button();
  if (kind === 'text') { show.hidden = true; box.hidden = false; }
}
function play() {
  if (kind === 'text') prepareText();
  if (!sentences.length) return kind === 'text' ? box.focus() : undefined;
  playing = true; button(); speak();
}
function move(by) {
  const next = step(at + by, by);
  if (!sentences[next]) return;
  at = next;
  if (playing) speak(); else if (kind === 'pdf') paint();
}

// ---------- pasted text ----------
let prepared = null;
function prepareText() {
  if (prepared !== box.value) { prepared = box.value; sentences = textSentences(prepared); at = 0; forget(); }
  show.replaceChildren();
  let end = 0;
  sentences.forEach((s, i) => {
    show.append(prepared.slice(end, s.a));
    const line = document.createElement('span'); line.className = 's'; line.onclick = () => { at = i; speak(); };
    let from = s.a;
    s.spans = s.words.map(w => {
      line.append(prepared.slice(from, w.a));
      const span = document.createElement('span'); span.className = 'w'; span.textContent = prepared.slice(w.a, w.z);
      line.append(span); from = w.z;
      return span;
    });
    show.append(line); s.line = line; end = s.z;
  });
  show.append(prepared.slice(end));
  if (sentences.length) { box.hidden = true; show.hidden = false; }
}

// ---------- a paper ----------
async function open(file, old) {
  if (!file) return;
  stop();
  if (!/\.pdf$/i.test(file.name) && file.type !== 'application/pdf') return note('Choose a PDF, or paste text into the box.');
  const mine = ++opening;
  note('Opening ' + file.name + '…');
  let next;
  try {
    if (!pdfjs) {
      pdfjs = await import('./pdfjs/pdf.min.mjs');
      pdfjs.GlobalWorkerOptions.workerSrc = new URL('./pdfjs/pdf.worker.min.mjs', import.meta.url).href;
    }
    next = await pdfjs.getDocument({ data: await file.arrayBuffer(), isEvalSupported: false, cMapUrl: 'pdfjs/cmaps/', cMapPacked: true, standardFontDataUrl: 'pdfjs/standard_fonts/' }).promise;
    const items = [], sizes = [];
    for (let n = 1; n <= next.numPages; n++) {
      const page = await next.getPage(n), view = page.getViewport({ scale: 1 }), content = await page.getTextContent();
      if (mine !== opening) return next.destroy();
      sizes.push({ page, w: view.width, h: view.height });
      for (const it of content.items) {
        const t = pdfjs.Util.transform(view.transform, it.transform);
        if (Math.abs(t[1]) > 0.1 * Math.abs(t[0])) continue; // sideways text
        items.push({ str: it.str, x: t[4], y: t[5], w: it.width, h: Math.hypot(t[2], t[3]) || 1, page: n - 1 });
      }
    }
    pdf?.destroy(); pdf = next; pages = sizes; sentences = toSentences(items, sizes); forget();
  } catch (e) {
    next?.destroy();
    if (mine !== opening) return;
    return note(e.name === 'PasswordException' ? 'This PDF is password-protected. Save a copy without the password and open that.' : 'This file could not be opened as a PDF.');
  }
  kind = 'pdf'; prepared = null;
  const id = pdf.fingerprints[0];
  old ??= await papers('readonly', s => s.get(id)).catch(() => null);
  if (mine !== opening) return;
  at = step(old?.at < sentences.length ? old.at : 0, 1);
  paper = { id, name: file.name.replace(/\.pdf$/i, ''), file, at, opened: Date.now() };
  box.hidden = show.hidden = true; sheets.hidden = $('tryType').hidden = false;
  drawPages(); button();
  if (!sentences[at]) { sentences = []; button(); $('tryWhere').textContent = ''; return note('This PDF has no readable text. It is probably a scan.'); }
  const letters = sentences.slice(0, 200).map(s => s.say).join('').replace(/[^\p{L}]/gu, ''), latin = letters.replace(/[^A-Za-z]/g, '');
  paint();
  const saved = await keep().then(list).then(() => true, () => false);
  if (mine !== opening || playing) return;
  note(latin.length < letters.length * .7 ? 'Only English can be read here for now. All Indian languages: updating soon.'
    : saved ? '' : 'This paper is open, but this browser would not save it for next time.');
}
function drawPages() {
  watcher?.disconnect(); sheets.replaceChildren(); sheets.scrollTop = 0;
  watcher = new IntersectionObserver(seen => {
    for (const { isIntersecting, target } of seen) isIntersecting ? render(pages[target.dataset.n]) : clear(pages[target.dataset.n]);
  }, { root: sheets, rootMargin: '600px 0px' });
  pages.forEach((p, n) => {
    p.sheet = document.createElement('div'); p.sheet.className = 'sheet'; p.sheet.dataset.n = n; p.sheet.style.aspectRatio = p.w + ' / ' + p.h;
    p.sheet.onclick = e => {
      const r = p.sheet.getBoundingClientRect(), x = (e.clientX - r.left) / r.width * p.w, y = (e.clientY - r.top) / r.height * p.h;
      const i = sentences.findIndex(s => s.rects.some(q => q.page === n && x >= q.x0 - 2 && x <= q.x1 + 2 && y >= q.y0 - 2 && y <= q.y1 + 2));
      if (i >= 0) { at = i; playing = true; button(); speak(); }
    };
    sheets.append(p.sheet); watcher.observe(p.sheet);
  });
}
async function render(p) {
  if (p.canvas) return;
  const canvas = p.canvas = document.createElement('canvas');
  const view = p.page.getViewport({ scale: Math.min(3, p.sheet.clientWidth / p.w * (devicePixelRatio || 1)) });
  canvas.width = view.width; canvas.height = view.height; p.sheet.prepend(canvas);
  p.task = p.page.render({ canvasContext: canvas.getContext('2d'), viewport: view });
  await p.task.promise.catch(() => {});
}
function clear(p) { p.task?.cancel(); p.canvas?.remove(); p.canvas = p.task = null; } // keeps long papers light on memory

// ---------- the highlight ----------
function paint(word = -1) {
  const s = sentences[at];
  if (!s) return;
  remember();
  if (kind === 'text') {
    show.querySelectorAll('.now, .lit').forEach(e => e.classList.remove('now', 'lit'));
    s.line.classList.add('now'); s.spans[word]?.classList.add('lit');
    keepInView(show, s.spans[word] || s.line);
    $('tryWhere').textContent = `Sentence ${at + 1} of ${sentences.length}`;
    return;
  }
  sheets.querySelectorAll('.mark').forEach(m => m.remove());
  const add = (r, name) => {
    const p = pages[r.page], m = document.createElement('i'); m.className = 'mark ' + name;
    Object.assign(m.style, { left: r.x0 / p.w * 100 + '%', top: r.y0 / p.h * 100 + '%', width: (r.x1 - r.x0) / p.w * 100 + '%', height: (r.y1 - r.y0) / p.h * 100 + '%' });
    p.sheet.append(m); return m;
  };
  const line = s.rects.map(r => add(r, 'line')), lit = (s.words[word]?.rects ?? []).map(r => add(r, 'word'));
  keepInView(sheets, lit[0] || line[0]);
  $('tryWhere').textContent = `Page ${s.rects[0].page + 1} of ${pages.length}`;
}
function keepInView(frame, e) { // scrolls only the reader, never the whole page
  if (!e) return;
  const f = frame.getBoundingClientRect(), r = e.getBoundingClientRect();
  if (r.top < f.top + 30 || r.bottom > f.bottom - 60) frame.scrollBy({ top: r.top - f.top - f.height / 3, behavior: 'smooth' });
}

// ---------- buttons ----------
go.onclick = () => playing ? stop() : play();
$('tryBack').onclick = () => move(-1); $('tryNext').onclick = () => move(1);
$('tryRate').onchange = () => { player.playbackRate = Number($('tryRate').value); if (playing && !natural()) speak(); };
$('tryVoice').onchange = () => { localStorage.setItem('hello-reader.voice', $('tryVoice').value); if (playing) speak(); };
if (localStorage.getItem('hello-reader.voice')) $('tryVoice').value = localStorage.getItem('hello-reader.voice') || 'af_heart';
$('tryOpen').onclick = () => $('tryFile').click();
$('tryFile').onchange = e => { open(e.target.files[0]); e.target.value = ''; };
$('tryType').onclick = () => {
  keep().catch(() => {}); paper = null;
  stop(); opening++; kind = 'text'; sentences = []; prepared = null; pdf?.destroy(); pdf = null; watcher?.disconnect(); sheets.replaceChildren();
  sheets.hidden = $('tryType').hidden = true; box.hidden = false; $('tryWhere').textContent = ''; note(''); button(); box.focus();
};
const area = $('reader');
area.ondragover = e => { e.preventDefault(); area.classList.add('drop'); };
area.ondragleave = () => area.classList.remove('drop');
area.ondrop = e => { e.preventDefault(); area.classList.remove('drop'); open(e.dataTransfer.files[0]); };
addEventListener('pagehide', () => { say?.cancel(); keep().catch(() => {}); });
list().catch(() => {});
say?.getVoices(); // starts loading the browser's voices too, in case the natural one cannot run
button();
