import * as pdfjs from '../pdfjs/pdf.min.mjs';
import { speak as speakHere } from './speak.js?v=6e8daaf4';
import { toSentences, textSentences } from './text.js?v=6e8daaf4';
import * as papers from './history.js?v=6e8daaf4';
import { store, duration, day, el } from './history.js?v=6e8daaf4';
import * as library from './library.js?v=6e8daaf4';
pdfjs.GlobalWorkerOptions.workerSrc = new URL('../pdfjs/pdf.worker.min.mjs', import.meta.url).href;

const $ = id => document.getElementById(id);
const scroller = $('scroller'), pane = $('textPane'), edit = $('edit'), audio = new Audio();
let paper = null, doc = null, places = [], pages = [], sentences = [], at = 0;
let playing = false, following = true, zoom = 1, turn = 0, loadId = 0, loaded = -1, starts = [], word = -1, voice = 'af_heart', opening = false;

function message(text) { $('message').textContent = text || ''; $('message').hidden = !text; }

// ---------- opening a paper ----------
async function readPdf(file, id) {
  const texts = [], views = [];
  const next = await pdfjs.getDocument({
    data: await file.arrayBuffer(), isEvalSupported: false,
    cMapUrl: '../pdfjs/cmaps/', cMapPacked: true, standardFontDataUrl: '../pdfjs/standard_fonts/',
  }).promise;
  const meta = await next.getMetadata().catch(() => null);
  for (let n = 1; n <= next.numPages && id === loadId; n++) {
    const page = await next.getPage(n), view = page.getViewport({ scale: 1 });
    const content = await page.getTextContent();
    views.push({ page, w: view.width, h: view.height });
    for (const it of content.items) {
      const t = pdfjs.Util.transform(view.transform, it.transform);
      if (Math.abs(t[1]) > 0.1 * Math.abs(t[0])) continue; // sideways text, e.g. the arXiv stamp
      texts.push({ str: it.str, x: t[4], y: t[5], w: it.width, h: Math.hypot(t[2], t[3]) || 1, page: n - 1 });
    }
  }
  return { next, meta, views, sentences: id === loadId ? toSentences(texts, views) : [] };
}
async function open(file, goTo) {
  if (!file) return;
  if (file.type.startsWith('text/') || /\.(txt|md)$/i.test(file.name)) return openText(await file.text(), null, 0, file.name.replace(/\.(txt|md)$/i, ''));
  await saveText();
  stop();
  const id = ++loadId;
  message('Opening ' + file.name.replace(/\.(pdf|txt|md)$/i, '') + '…');
  let read;
  try { read = await readPdf(file, id); } catch (e) {
    if (id !== loadId) return;
    return message(e.name === 'PasswordException' ? 'This PDF is password-protected. Save a copy without the password and open that.'
      : 'This file could not be opened as a PDF. Try downloading it again.');
  }
  if (id !== loadId) return read?.next.destroy();
  const { next, meta, views } = read;
  doc?.destroy();
  drop();
  doc = next;
  sentences = read.sentences; at = 0;
  const id0 = doc.fingerprints[0], old = await papers.get(id0).catch(() => null);
  if (id !== loadId) return;
  const heard = sentences.filter(s => !s.ref);
  paper = {
    name: file.name.replace(/\.(pdf|txt|md)$/i, ''), added: Date.now(), notes: [], ...old, id: id0, file, opened: Date.now(),
    total: sentences.length, pages: views.length, size: file.size, author: meta?.info?.Author?.trim() || '',
    kind: 'pdf',
    chars: heard.reduce((n, s) => n + s.size + 4, 0), words: heard.reduce((n, s) => n + s.words.length, 0),
  };
  showName();
  show('reader');
  buildPages(views);
  papers.save(paper, !!old).then(() => paper?.id === id0 && !old?.thumb && makeThumb(views[0], paper))
    .catch(() => message('This is open, but it could not be saved to your library. Your library may be full, or the connection was lost.'));
  drawNotes(); drawDetails(); drawContents(id);
  $('seek').max = Math.max(0, sentences.length - 1);
  showPlay();
  following = true; $('follow').hidden = true; scroller.scrollTop = 0;
  if (!sentences.length) {
    $('where').textContent = $('left').textContent = '';
    return message('This PDF has no readable text. It is probably a scan and needs OCR before it can be read aloud.');
  }
  message('');
  const saved = goTo ?? (store.get('done.' + paper.id) ? 0 : Number(store.get('at.' + paper.id)) || 0);
  opening = true; select(saved < sentences.length ? saved : 0, saved > 0); opening = false;
  const first = step(at, 1);
  if (first < sentences.length && voice !== 'browser') clip(first).catch(() => {}); // ready by the time Read aloud is pressed
  if (!old && goTo === undefined && $('autoStart').checked) play(); // a new paper starts reading from the top
  return true;
}

// ---------- writing and listening to text ----------
// The text lives in an ordinary text box. An invisible copy with the same line breaks sits under it
// and tells us where each word is, so the highlight can be drawn behind the text while it stays editable.
let unsaved = false, saving = Promise.resolve(), parseTimer, saveTimer, lastLength = 0, pasting = false;
const isText = () => paper?.kind === 'text' || !paper;
function openText(text, old, goTo, name = '') {
  saveText(); stop(); loadId++; drop(); doc?.destroy();
  doc = null; pages = []; places = []; $('pages').replaceChildren(); message('');
  untitled = false;
  paper = old ? { ...old, notes: old.notes ?? [], opened: Date.now() } : null;
  edit.value = text; at = 0;
  if (!old && text.trim()) startText(name);
  parse();
  if (old) papers.update(old.id, { opened: paper.opened, name: paper.name }).catch(() => {});
  $('noteForm').hidden = true; $('saved').textContent = '';
  showPanel(false); showName(); show('write'); pane.scrollTop = 0;
  if (sentences.length) {
    const from = goTo ?? (store.get('done.' + paper.id) ? 0 : Number(store.get('at.' + paper.id)) || 0);
    opening = true; select(from < sentences.length ? from : 0, from > 0); opening = false;
  }
  if (!old && text.trim()) { unsaved = true; saveText(); }
  return true;
}
// A new text gets a title of its own: a long first line is broken after five words, with a blank line below.
let untitled = false;
function spaceTitle() {
  untitled = false;
  const text = edit.value.replace(/^(\s*\S+(?:[^\S\n]+\S+){4})[^\S\n]+(?=\S)/, '$1\n\n');
  if (text === edit.value) return false;
  edit.value = text;
  return true;
}
function finishTitle() { if (untitled && spaceTitle()) { unsaved = true; edited(); saveText(); } }
function startText(name) {
  untitled = !name;
  const id = [...crypto.getRandomValues(new Uint8Array(12))].map(b => b.toString(16).padStart(2, '0')).join('');
  paper = { id: 'text-' + id, kind: 'text', name, named: !!name, notes: [], added: Date.now(), opened: Date.now() };
}
function parse() {
  clearTimeout(parseTimer); parseTimer = undefined;
  sentences = textSentences(edit.value); lastLength = edit.value.length;
  if (paper) {
    paper.total = sentences.length; paper.size = edit.value.length;
    paper.chars = sentences.reduce((n, s) => n + s.size + 4, 0); paper.words = sentences.reduce((n, s) => n + s.words.length, 0);
    if (!paper.named) {
      // The title is the first line, or its first five words, until someone types their own.
      paper.name = edit.value.trim().split('\n')[0].split(/\s+/).slice(0, 5).join(' ').slice(0, 100).replace(/[\s.,;:।꯫]+$/, '') || 'Untitled text';
    }
    // Notes stay with their sentence when text is added or removed around it.
    for (const n of paper.notes) if (sentences[n.at]?.say !== n.quote) {
      let best = -1;
      sentences.forEach((s, i) => { if (s.say === n.quote && (best < 0 || Math.abs(i - n.at) < Math.abs(best - n.at))) best = i; });
      if (best >= 0) n.at = best;
    }
    drawDetails(); drawContents(loadId);
  }
  $('seek').max = Math.max(0, sentences.length - 1);
  fit(); showName(); showPlay();
  if (!sentences.length) $('where').textContent = $('left').textContent = '';
}
function fit() { // keeps the copy and the height of the text box in step
  $('mirror').textContent = edit.value + '\n';
  edit.style.height = $('mirror').offsetHeight + 'px';
}
function edited() {
  const caret = edit.selectionStart, grown = edit.value.length - lastLength;
  if (playing) pause();
  turn++; loaded = -1; drop(); $('status').textContent = '';
  let anchor = sentences[at]?.a ?? 0;
  if (!lastLength) anchor = 0; // the box was empty
  else if (caret - Math.max(0, grown) <= anchor) anchor = Math.max(0, anchor + grown);
  $('marks').replaceChildren();
  if (!paper && edit.value.trim()) startText('');
  parse();
  at = 0;
  while (at + 1 < sentences.length && sentences[at + 1].a <= anchor) at++;
  if (sentences.length) select(at, false); else at = 0;
  drawNotes();
}
edit.onpaste = () => { pasting = !edit.value.trim() && $('autoStart').checked; };
edit.oninput = () => {
  message('');
  if (paper || edit.value.trim()) { unsaved = true; $('saved').textContent = 'Editing'; }
  if (pasting) { pasting = false; spaceTitle(); edited(); untitled = false; saveText(); if (sentences.length) { unlock(); select(0); play(); } return; }
  fit(); $('marks').replaceChildren(); if (playing) pause(); turn++; loaded = -1;
  clearTimeout(parseTimer); parseTimer = setTimeout(edited, 250);
  clearTimeout(saveTimer); saveTimer = setTimeout(saveText, 1000);
};
function saveText() {
  clearTimeout(saveTimer);
  if (!unsaved || paper?.kind !== 'text') return saving;
  if (parseTimer) edited();
  unsaved = false;
  const mine = paper, copy = { ...paper, notes: [...paper.notes] }, text = edit.value;
  return saving = saving.then(() => papers.saveText(copy, text)).then(
    () => { if (paper === mine && !unsaved) $('saved').textContent = 'Saved'; },
    () => { if (paper === mine) { unsaved = true; $('saved').textContent = 'Not saved'; saveTimer = setTimeout(saveText, 5000); } });
}
document.addEventListener('visibilitychange', () => { if (document.hidden) saveText(); });
addEventListener('beforeunload', e => { if (unsaved) { saveText(); e.preventDefault(); } });
// A click moves the reading position to that sentence; typing there works as usual.
edit.onclick = () => {
  if (parseTimer || edit.selectionStart !== edit.selectionEnd) return;
  const i = sentences.findIndex(s => edit.selectionStart >= s.a && edit.selectionStart <= s.z);
  if (i >= 0 && i !== at) go(i);
};
// A double click reads from that sentence.
edit.ondblclick = () => {
  if (parseTimer) edited();
  const i = sentences.findIndex(s => edit.selectionStart >= s.a && edit.selectionStart <= s.z);
  if (i < 0) return;
  go(i); if (!playing) play();
};
edit.onchange = finishTitle; // when they leave the box, so the text never moves while they type
edit.onkeydown = e => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); finishTitle(); $('play').click(); } };
$('fresh').onclick = () => openText('', null);
function areas(a, z) { // where a stretch of text is, relative to the sheet
  const range = document.createRange(), node = $('mirror').firstChild, box = $('mirror').getBoundingClientRect();
  range.setStart(node, a); range.setEnd(node, z);
  return [...range.getClientRects()].filter(r => r.width > 0).map(r => ({ x: r.left - box.left, y: r.top - box.top, w: r.width, h: r.height }));
}
new ResizeObserver(() => requestAnimationFrame(() => { if (!pane.hidden && !$('reader').hidden) redraw(); })).observe(pane);
let sheetWidth = 0;
function redraw(force) {
  if (!force && sheetWidth === $('sheet').clientWidth) return;
  sheetWidth = $('sheet').clientWidth; fit(); $('marks').replaceChildren();
  if (sentences.length && !parseTimer) { paint(sentences[at], 'mark'); drawPins(); word = -1; }
}

function showName() {
  $('title').value = paper?.name ?? '';
  document.title = (paper ? paper.name + ' · ' : '') + 'Hello Reader';
  $('now').hidden = !paper; $('nowName').textContent = paper?.name ?? '';
}
$('title').onchange = () => {
  const name = $('title').value.trim();
  if (!paper || !name) return showName();
  paper.name = name; paper.named = true; showName();
  if (unsaved) saveText(); else saving.then(() => papers.update(paper.id, { name, named: true })).catch(() => message('The new name could not be saved.'));
};
$('title').onkeydown = e => { if (e.key === 'Enter') e.target.blur(); };

async function makeThumb(view, target) {
  const canvas = document.createElement('canvas'), viewport = view.page.getViewport({ scale: 240 / view.w });
  canvas.width = 240; canvas.height = viewport.height;
  try {
    await view.page.render({ canvasContext: canvas.getContext('2d'), viewport }).promise;
    target.thumb = canvas.toDataURL('image/jpeg', 0.8);
    await papers.update(target.id, { thumb: target.thumb });
  } catch { /* the library shows a blank cover */ }
}

// ---------- library ----------
// Three screens share one player: write (text to speech), reader (PDF) and shelf (the Papers and Texts lists).
function show(name) {
  if (name === 'shelf' && playing) pause(); // leaving the paper or text stops the reading
  if (name !== 'shelf') name = isText() ? 'write' : 'reader';
  $('shelf').hidden = name !== 'shelf'; $('reader').hidden = name === 'shelf';
  scroller.hidden = name === 'write'; pane.hidden = $('fresh').hidden = $('saved').hidden = name !== 'write';
  document.body.dataset.view = name;
  showPlay();
  if (name === 'shelf') saveText().then(library.refresh);
  if (name === 'write') { redraw(true); if (!edit.value) edit.focus(); else if (sentences.length) reveal(); }
  if (name === 'reader' && pages.length) { layout(); if (sentences.length) reveal(); }
}
async function openSaved(p, goTo) {
  if (paper?.id === p.id) { show('reader'); if (goTo !== undefined) go(goTo); return; }
  message('Opening ' + p.name + '…');
  try {
    if (p.kind !== 'text') return await open(await papers.load(p), goTo);
    await saveText();
    const text = await (await papers.load(p)).text();
    return openText(text, await papers.get(p.id) ?? p, goTo);
  } catch { message('This file could not be opened. Its file may have been moved.'); }
}
function closePaper() {
  loadId++; stop(); drop(); doc?.destroy();
  doc = paper = null; sentences = []; pages = []; places = [];
  $('pages').replaceChildren(); $('marks').replaceChildren(); edit.value = ''; unsaved = false; clearTimeout(saveTimer); fit(); showName();
  $('where').textContent = $('left').textContent = '';
  $('seek').value = 0; showPlay();
}
library.setup({ open: openSaved, show: () => show('shelf'),
  removed: id => { if (paper?.id === id) closePaper(); },
  renamed: (id, name) => { if (paper?.id === id) { paper.name = name; paper.named = true; showName(); } } });
$('now').onclick = () => show('reader');
const mine = papers.account;
// Papers kept in the browser before there were accounts belong to the owner.
mine.then(a => a.owner ? papers.moveOld() : 0).then(n => {
  if (n) message(`${n === 1 ? 'Your paper was' : `Your ${n} papers were`} copied to your library.`);
  library.refresh();
}).catch(() => { library.refresh(); message('Some older papers could not be copied to your library. Reload the page to try again.'); });

// ---------- side panel ----------
function showTab(name) {
  document.querySelectorAll('[data-tab]').forEach(b => b.setAttribute('aria-selected', b.dataset.tab === name));
  for (const t of ['contents', 'notes', 'details']) $(t).hidden = t !== name;
}
function showPanel(on) { $('panel').hidden = !on; $('panelToggle').setAttribute('aria-expanded', on); }
document.querySelectorAll('[data-tab]').forEach(b => b.onclick = () => showTab(b.dataset.tab));
$('panelToggle').onclick = () => showPanel($('panel').hidden);
showTab('contents'); showPanel(innerWidth > 900);

// sentence index of each entry in Contents
async function drawContents(id) {
  let found = [];
  try {
    const walk = async (items, depth) => {
      for (const it of items) {
        const dest = typeof it.dest === 'string' ? await doc.getDestination(it.dest) : it.dest;
        if (dest) {
          const n = typeof dest[0] === 'number' ? dest[0] : await doc.getPageIndex(dest[0]);
          const y = typeof dest[3] === 'number' ? pages[n].page.getViewport({ scale: 1 }).convertToViewportPoint(dest[2] || 0, dest[3])[1] : 0;
          const want = it.title.replace(/[^\p{L}]/gu, '').toLowerCase();
          let i = -1; // the matching text closest to where the link points; a figure can carry the same title
          sentences.forEach((s, k) => {
            const top = s.rects[0];
            if (top.page === n && want && s.say.replace(/[^\p{L}]/gu, '').toLowerCase().startsWith(want) &&
              (i < 0 || Math.abs(top.y0 - y) < Math.abs(sentences[i].rects[0].y0 - y))) i = k;
          });
          if (i < 0) i = sentences.findIndex(s => s.rects[0].page === n && s.rects[0].y1 >= y);
          if (i >= 0) found.push({ title: it.title, depth, i });
        }
        if (it.items?.length && depth < 2) await walk(it.items, depth + 1);
      }
    };
    if (doc) await walk(await doc.getOutline() ?? [], 0);
  } catch { found = []; }
  if (id !== loadId) return;
  if (!found.length) found = sentences.flatMap((s, i) => s.head ? [{ title: s.say, depth: 0, i }] : []);
  if (found.length < 2 && !isText()) found = pages.map((_, n) => ({ title: 'Page ' + (n + 1), depth: 0, i: sentences.findIndex(s => s.rects[0].page === n) })).filter(f => f.i >= 0);
  places = found.map(f => f.i);
  $('contents').replaceChildren(...found.map(f => {
    const b = el('button', 'place', f.title);
    b.style.paddingLeft = 12 + f.depth * 16 + 'px';
    b.onclick = () => go(f.i);
    return b;
  }));
  if (!found.length) $('contents').append(el('p', 'hintline', 'Short lines without a full stop are shown here as headings.'));
  drawPlace();
}
function drawPlace() {
  let now = -1;
  places.forEach((i, k) => { if (i <= at && (now < 0 || i >= places[now])) now = k; });
  [...$('contents').querySelectorAll('.place')].forEach((b, k) => b.setAttribute('aria-current', k === now));
}

function drawDetails() {
  const rows = [...(paper.kind === 'text' ? [] : [['Author', paper.author || 'Not given in the file']]), ...(paper.kind === 'text' ? [] : [['Pages', paper.pages]]), ['Words read aloud', paper.words.toLocaleString()],
    ['Listening time at 1x', duration(paper.chars)], ['File size', paper.size < 1e6 ? Math.ceil(paper.size / 1024) + ' KB' : (paper.size / 1048576).toFixed(1) + ' MB'], ['Added', day(paper.added)]];
  $('details').replaceChildren(...rows.flatMap(([k, v]) => [el('dt', '', k), el('dd', '', String(v))]));
}

let noteAt = 0;
function startNote() {
  if (!sentences.length) return;
  if ($('reader').hidden) show('reader');
  noteAt = at; showPanel(true); showTab('notes');
  $('noteForm').hidden = false; $('noteQuote').textContent = sentences[at].say;
  $('noteText').value = ''; $('noteText').focus();
}
function saveNotes() {
  drawNotes();
  return saving.then(() => papers.update(paper.id, { notes: paper.notes })).then(r => { if (!r) throw new Error('missing'); }).catch(() => message('The note could not be saved. Check your connection and try again.'));
}
function drawNotes() {
  if (!paper) return;
  $('noteForm').hidden = true;
  $('noNotes').hidden = paper.notes.length > 0; $('copyNotes').hidden = !paper.notes.length;
  $('noteList').replaceChildren(...paper.notes.map(n => {
    const b = el('button', 'open note', el('span', 'names', el('b', '', n.text || 'Bookmark'), el('q', '', n.quote), el('small', '', isText() ? 'Sentence ' + (n.at + 1) : 'Page ' + n.page)));
    const del = el('button', 'quiet', 'Delete');
    b.onclick = () => go(n.at);
    del.onclick = () => { paper.notes = paper.notes.filter(m => m !== n); saveNotes(); };
    return el('li', '', b, del);
  }));
  drawPins();
}
function drawPins() {
  document.querySelectorAll('.pin').forEach(p => p.remove());
  for (const n of paper?.notes ?? []) if (sentences[n.at]) {
    if (isText()) { const [r] = areas(sentences[n.at].a, sentences[n.at].z); if (r) stamp({ ...r, x: r.x - 9, w: 4 }, 'pin'); continue; }
    const r = sentences[n.at].rects[0];
    mark({ ...r, x0: r.x0 - 9, x1: r.x0 - 5 }, 'pin');
  }
}
$('addNote').onclick = startNote;
$('noteCancel').onclick = () => { $('noteForm').hidden = true; };
$('noteForm').onsubmit = e => {
  e.preventDefault();
  const s = sentences[noteAt];
  paper.notes = [...paper.notes, { at: noteAt, page: isText() ? undefined : s.rects[0].page + 1, quote: s.say, text: $('noteText').value.trim(), made: Date.now() }].sort((a, b) => a.at - b.at);
  saveNotes();
};
async function copy(text) {
  if (navigator.clipboard) return navigator.clipboard.writeText(text);
  const box = Object.assign(document.createElement('textarea'), { value: text }); // plain http
  document.body.append(box); box.select();
  const done = document.execCommand('copy'); box.remove();
  if (!done) throw new Error('copy');
}
$('copyNotes').onclick = async () => {
  const text = paper.name + '\n\n' + paper.notes.map(n => `${n.page ? `Page ${n.page}: ` : ''}"${n.quote}"${n.text ? '\n' + n.text : ''}`).join('\n\n');
  try { await copy(text); $('copyNotes').textContent = 'Copied'; } catch { $('copyNotes').textContent = 'Could not copy'; }
  setTimeout(() => { $('copyNotes').textContent = 'Copy all notes'; }, 1500);
};

function buildPages(views) {
  seen.disconnect();
  pages = views.map((v, i) => {
    const el = document.createElement('div');
    el.className = 'page'; el.dataset.n = i;
    el.setAttribute('aria-label', 'Page ' + (i + 1));
    return { ...v, el, canvas: null, task: null, visible: false };
  });
  $('pages').replaceChildren(...pages.map(p => p.el));
  zoom = 1; layout();
  pages.forEach(p => seen.observe(p.el));
}

// ---------- drawing ----------
const scaleFor = p => Math.min(scroller.clientWidth - 48, 900) / p.w * zoom;
function layout() {
  const mid = scroller.scrollTop / (scroller.scrollHeight || 1);
  for (const p of pages) {
    const s = scaleFor(p);
    p.el.style.width = p.w * s + 'px'; p.el.style.height = p.h * s + 'px';
  }
  scroller.scrollTop = mid * scroller.scrollHeight;
  $('zoomFit').textContent = Math.round(zoom * 100) + '%';
  pages.filter(p => p.visible).forEach(draw);
}
// Only pages near the viewport keep a canvas, so long papers stay light.
const seen = new IntersectionObserver(entries => {
  for (const e of entries) {
    const p = pages[e.target.dataset.n];
    if (!p || p.el !== e.target) continue;
    p.visible = e.isIntersecting;
    if (p.visible) draw(p);
    else { p.task?.cancel(); p.task = null; p.canvas?.remove(); p.canvas = null; }
  }
}, { root: scroller, rootMargin: '100% 0px' });

async function draw(p) {
  p.task?.cancel();
  const canvas = document.createElement('canvas');
  const scale = Math.min(scaleFor(p) * (devicePixelRatio || 1), Math.sqrt(16e6 / (p.w * p.h)));
  const viewport = p.page.getViewport({ scale });
  canvas.width = viewport.width; canvas.height = viewport.height;
  const task = p.task = p.page.render({ canvasContext: canvas.getContext('2d'), viewport });
  try { await task.promise; } catch { return; } // cancelled by a newer draw
  if (p.task !== task) return;
  p.task = null;
  p.canvas?.remove(); p.canvas = canvas; p.el.prepend(canvas);
}

// ---------- position ----------
function stamp(r, kind) {
  const m = el('div', kind);
  m.style.cssText = `left:${r.x}px;top:${r.y}px;width:${r.w}px;height:${r.h}px`;
  $('marks').append(m);
}
function paint(item, kind) { if (isText()) areas(item.a, item.z).forEach(r => stamp(r, kind)); else item.rects.forEach(r => mark(r, kind)); }
function mark(r, kind) {
  const p = pages[r.page], m = document.createElement('div');
  m.className = kind;
  m.style.cssText = `left:${r.x0 / p.w * 100}%;top:${r.y0 / p.h * 100}%;width:${(r.x1 - r.x0) / p.w * 100}%;height:${(r.y1 - r.y0) / p.h * 100}%`;
  p.el.append(m);
}
function showLeft() {
  let size = 0;
  for (let i = at; i < sentences.length; i++) if (!skipped(i)) size += sentences[i].size + 4;
  $('left').textContent = duration(size, Number($('rate').value)) + ' left';
}
function select(i, scroll = true) {
  at = Math.max(0, Math.min(sentences.length - 1, i));
  document.querySelectorAll('.mark, .word').forEach(m => m.remove());
  paint(sentences[at], 'mark');
  $('seek').value = at;
  $('where').textContent = isText() ? `Sentence ${at + 1} of ${sentences.length}` : `Page ${sentences[at].rects[0].page + 1} of ${pages.length}`; showLeft();
  if (!opening) papers.place(paper.id, { at }); drawPlace();
  if (scroll && following && $('autoscroll').checked) reveal();
}
function reveal(item = sentences[at]) {
  if ($('reader').hidden) return;
  const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (isText()) { // scrolls only when the voice is about to leave the comfortable part of the screen
    const [box] = areas(item.a, item.z);
    if (!box) return;
    const y = box.y + $('sheet').offsetTop, top = y - pane.scrollTop;
    if (top < pane.clientHeight * 0.08 || top > pane.clientHeight * 0.7) pane.scrollTo({ top: y - pane.clientHeight * 0.3, behavior: calm ? 'auto' : 'smooth' });
    return;
  }
  const r = item.rects[0], p = pages[r.page], s = scaleFor(p);
  const box = p.el.getBoundingClientRect(), view = scroller.getBoundingClientRect();
  const top = box.top - view.top + scroller.scrollTop + r.y0 * s;
  const left = box.left - view.left + scroller.scrollLeft + r.x0 * s;
  const inX = left >= scroller.scrollLeft && left + 200 < scroller.scrollLeft + scroller.clientWidth;
  scroller.scrollTo({ top: top - scroller.clientHeight * 0.35, left: inX ? scroller.scrollLeft : left - 24, behavior: calm ? 'auto' : 'smooth' });
}
function detach() {
  if (!playing || !following || !$('autoscroll').checked) return;
  following = false; $('follow').hidden = false;
}
function attach() { following = true; $('follow').hidden = true; if (sentences.length) reveal(); }

// ---------- speech ----------
const skipped = i => $('skipRefs').checked && sentences[i]?.ref;
function step(i, dir) { while (skipped(i)) i += dir; return i; }

// The server speaks one sentence at a time; the next ones are fetched early so there is no gap.
// Each sentence goes to a voice that can read its letters: Hindi for Devanagari, Manipuri for Meitei Mayek and Bengali letters.
// Manipuri in Roman letters is recognised by its common words and endings.
const count = (say, letters) => (say.match(letters) || []).length;
const ENGLISH = /^(the|of|and|to|in|is|that|it|was|for|on|are|with|as|be|this|have|from|or|by|not|but|what|all|we|when|you|he|she|they|his|her|an|at|which|will|can|has|our|your|if|do|how|i|my|there|their|were|been|more|about|no|out|so)$/;
const MANIPURI = /^(eikhoi|eina|ei|nang|nakhoi|makhoi|mahak|ama|asi|adu|masi|madu|amasung|amadi|numit|ngasi|matam|yam|yamna|leire|leite|natte|oi|oire|karino|kari|hayna|haina|touba|touna)$|.{2,}(gi|gidamak|khoi|khoina|singna|singgi|singbu|bani|gani|khre|khini|ribasi|bagi|daba|naba|nabagi|lammi|rammi|duna|ragadi|ngda|mda|mna|jing|sung|roi|bu)$/;
function roman(say) {
  const words = say.toLowerCase().match(/[a-z]+(?:-[a-z]+)*/g) || [];
  return { english: words.filter(w => ENGLISH.test(w)).length / (words.length || 1), manipuri: words.filter(w => MANIPURI.test(w)).length / (words.length || 1), words: words.length };
}
function voiceFor(say) {
  if (count(say, /[\uabc0-\uabff\uaae0-\uaaf6\u0980-\u09ff]/g) > say.length / 3) return voice[0] === 'm' ? voice : store.get('manipuri') || 'mn_thoibi';
  if (count(say, /[\u0900-\u097f]/g) > say.length / 3) return voice[0] === 'h' ? voice : store.get('hindi') || 'hf_alpha';
  if (!'abhm'.includes(voice[0])) return voice; // someone reading French, Spanish and so on
  const r = roman(say);
  const manipuri = !r.words ? voice[0] === 'm' : r.english >= .2 ? false : r.manipuri >= .4 && r.words > 2 ? true : leaning();
  if (manipuri) return voice[0] === 'm' ? voice : store.get('manipuri') || 'mn_thoibi';
  return voice[0] === 'm' ? store.get('english') || 'af_heart' : voice;
}
// Headings and names do not show their language, so they follow the rest of the text.
let leaned = null, leans = false;
function leaning() {
  if (leaned !== sentences) {
    let n = 0;
    for (const s of sentences.slice(0, 400)) {
      if (count(s.say, /[\uabc0-\uabff\u0980-\u09ff]/g)) { n++; continue; }
      const r = roman(s.say);
      if (r.english >= .2) n--; else if (r.manipuri >= .4 && r.words > 2) n++;
    }
    leaned = sentences; leans = n > 0 || n === 0 && voice[0] === 'm';
  }
  return leans;
}
const clips = new Map(); // sentence index -> Promise of {url, starts}
function clip(i) {
  if (!clips.has(i)) {
    const p = speakHere('speak', { turn,
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ words: sentences[i].words.map(w => w.say), voice: voiceFor(sentences[i].say) }),
    }).then(async r => {
      if (!r.ok) throw new Error(r.status);
      return { starts: JSON.parse(r.headers.get('X-Word-Starts') || '[]'), url: URL.createObjectURL(await r.blob()) };
    });
    p.catch(() => { if (clips.get(i) === p) clips.delete(i); });
    clips.set(i, p);
  }
  return clips.get(i);
}
function drop(keep = () => false) {
  for (const [i, p] of clips) if (!keep(i)) { clips.delete(i); p.then(c => URL.revokeObjectURL(c.url), () => {}); }
}


// ---------- the browser's own voice (website only) ----------
// The most natural English voice this browser has: neural and premium voices first.
const synth = globalThis.speechSynthesis; // missing in a few browsers: then only Heart reads
let best; // chosen once, and again when the browser's list of voices changes
function browserVoice() {
  if (best !== undefined) return best;
  const all = synth?.getVoices().filter(v => /^en/i.test(v.lang)) || [];
  const rank = v => (/natural|neural/i.test(v.name) ? 0 : /premium/i.test(v.name) ? 1 : /enhanced|siri/i.test(v.name) ? 2 : /google us english/i.test(v.name) ? 3 : /google/i.test(v.name) ? 4 : /samantha|ava|zoe|allison|aria|jenny|guy/i.test(v.name) ? 5 : 9) + (/en[-_]US/i.test(v.lang) ? 0 : 0.5);
  const v = all.sort((a, b) => rank(a) - rank(b))[0] || null;
  if (v) best = v; // an empty list means the voices are still loading
  return v;
}
synth?.getVoices(); synth?.addEventListener?.('voiceschanged', () => { best = undefined; });
// Chrome's online Google voices go quiet after about 15 seconds; a pause and resume every 10 keeps them going.
setInterval(() => { if (synth?.speaking && !synth.paused && /google/i.test(spoken?.voice?.name || '')) { synth.pause(); synth.resume(); } }, 10000);
let spoken; // kept, so that Chrome does not drop the sentence halfway
function speakBrowser(mine, i) {
  const s = sentences[i], starts = []; let text = '';
  for (const w of s.words) { starts.push(text.length); text += w.say + ' '; }
  const u = spoken = new SpeechSynthesisUtterance(text), v = browserVoice();
  if (v) u.voice = v; u.lang = v?.lang || 'en-US'; u.rate = Number($('rate').value);
  u.onstart = () => { if (mine === turn) $('status').textContent = ''; };
  u.onboundary = e => {
    if (mine !== turn || (e.name && e.name !== 'word') || !$('showWord').checked) return;
    let w = starts.length - 1; while (w > 0 && starts[w] > e.charIndex) w--;
    if (w !== word) { word = w; markWord(); }
  };
  u.onend = () => { if (mine !== turn || !playing) return; const next = step(i + 1, 1); if (next >= sentences.length) finish(); else { at = next; speak(); } };
  u.onerror = e => { if (mine === turn && !/interrupted|canceled/.test(e.error)) { stop(); message('The browser voice stopped. Press play to try again, or choose Heart in the voice menu.'); } };
  word = -1; synth.resume(); synth.speak(u); // resume: Chrome can be left paused after a reload
}
async function speak() {
  synth?.cancel();
  const mine = ++turn; // anything belonging to an older turn is ignored
  audio.pause(); loaded = -1;
  const i = step(at, 1);
  if (i >= sentences.length) return finish();
  select(i);
  if (voice === 'browser') { if (!synth) { stop(); return message('This browser has no voice of its own. Choose Heart in the voice menu.'); } loaded = i; return speakBrowser(mine, i); }
  const slow = setTimeout(() => { if (mine === turn) $('status').textContent = 'Preparing voice…'; }, 400);
  try {
    if (voiceFor(sentences[i].say)[0] === 'm') { // these take longer, and are quicker to make together
      for (let k = i, n = 0; n < 4 && k < sentences.length; n++, k = step(k + 1, 1)) clip(k).catch(() => {});
    }
    const c = await clip(i);
    clearTimeout(slow);
    if (mine !== turn) return;
    $('status').textContent = '';
    audio.src = c.url; loaded = i; starts = c.starts; word = -1;
    audio.playbackRate = Number($('rate').value);
    if (playing) await audio.play();
    drop(k => k >= i - 1 && k <= i + 8);
    for (let k = i, n = 0; n < 3 && mine === turn; n++) {
      k = step(k + 1, 1);
      if (k >= sentences.length) break;
      await clip(k).catch(() => {});
    }
  } catch (e) {
    if (mine !== turn || e.name === 'AbortError') return;
    if (e.name === 'NotAllowedError') { pause(); return message('Press the play button to start.'); } // the browser wants a click first
    stop(); message(e.message === '503' ? 'Only English can be read here for now. All Indian languages: updating soon.' : 'The voice stopped. Press play to try again. If it keeps stopping, reload the page.');
  } finally {
    clearTimeout(slow);
    if (mine === turn) $('status').textContent = '';
  }
}
audio.onended = () => {
  if (!playing || loaded !== at) return;
  if (at + 1 >= sentences.length) finish(); else { at++; speak(); }
};
audio.onplaying = () => { cancelAnimationFrame(ticking); tick(); };
let ticking;
function tick() {
  if (!playing || loaded !== at) return;
  let w = starts.length - 1;
  while (w > 0 && starts[w] > audio.currentTime) w--;
  if (w >= 0 && w !== word && $('showWord').checked) { word = w; markWord(); }
  ticking = requestAnimationFrame(tick);
}
function markWord() {
  document.querySelectorAll('.word').forEach(m => m.remove());
  const w = sentences[at].words[word];
  if (!w) return;
  paint(w, 'word');
  if ($('reader').hidden || !following || !$('autoscroll').checked) return;
  if (isText()) return reveal(w);
  if (!w.rects.length) return;
  // A long sentence can run into the next column or page.
  const r = w.rects[0], y = pages[r.page].el.getBoundingClientRect().top - scroller.getBoundingClientRect().top + r.y0 * scaleFor(pages[r.page]);
  if (word > 0 && (y < 0 || y > scroller.clientHeight * 0.85)) reveal(w);
}

function play() {
  if (parseTimer) edited(); // use the text as it is now
  if (!sentences.length) return;
  message('');
  if (store.get('done.' + paper.id)) papers.place(paper.id, { done: false });
  playing = true; showPlay();
  attach();
  if (loaded === at && !audio.ended) return audio.play().catch(() => {}); // carry on mid-sentence
  audio.play().catch(() => {}); // Safari only allows later playback if it is first asked for during the click
  speak();
}
function showPlay() {
  const on = playing;
  for (const c of ['prev', 'next', 'seek', 'addNote']) $(c).disabled = !sentences.length;
  $('play').disabled = !sentences.length;
  $('play').classList.toggle('on', on);
  $('play').setAttribute('aria-label', on ? 'Pause' : 'Read aloud'); $('play').title = (on ? 'Pause' : 'Read aloud') + ' (Space)';
}
function pause() { playing = false; audio.pause(); synth?.cancel(); loaded = -1; showPlay(); $('follow').hidden = true; following = true; }
function stop() { pause(); turn++; loaded = -1; $('status').textContent = ''; }
function finish() { stop(); papers.place(paper.id, { done: true }); message('Finished reading.'); }
function go(i) {
  if (!sentences.length) return;
  message(''); following = true; $('follow').hidden = true;
  turn++; loaded = -1; audio.pause();
  select(i); if (playing) speak();
}

// ---------- controls ----------
$('add').onclick = () => $('file').click();
$('paste').onclick = () => { if (isText()) show('write'); else openText('', null); };
// Safari only allows sound later if something is played during the click or paste itself.
function unlock() {
  loaded = -1;
  audio.src = 'data:audio/wav;base64,UklGRiYAAABXQVZFZm10IBAAAAABAAEAQB8AAIA+AAACABAAZGF0YQIAAAAAAA==';
  audio.play().catch(() => {});
}
$('file').onchange = e => { open(e.target.files[0]); e.target.value = ''; };
$('play').onclick = () => playing ? pause() : play();
$('prev').onclick = () => go(Math.max(0, step(at - 1, -1)));
$('next').onclick = () => go(step(at + 1, 1));
$('seek').oninput = e => { following = true; select(Number(e.target.value)); };
$('seek').onchange = e => go(Number(e.target.value));
$('rate').onchange = () => { store.set('rate', $('rate').value); audio.playbackRate = Number($('rate').value); if (sentences.length) showLeft(); if (voice === 'browser' && playing) speak(); };
$('showWord').onchange = () => { word = -1; document.querySelectorAll('.word').forEach(m => m.remove()); };
for (const c of ['autoscroll', 'showWord', 'skipRefs', 'autoStart']) { // remember the options
  if (store.get(c)) $(c).checked = store.get(c) === 'true';
  $(c).addEventListener('change', () => store.set(c, $(c).checked));
}
const setTheme = t => { if (t) document.documentElement.dataset.theme = t; else delete document.documentElement.dataset.theme; };
$('theme').value = store.get('theme') || ''; setTheme($('theme').value);
$('theme').onchange = () => { store.set('theme', $('theme').value); setTheme($('theme').value); };
$('skipRefs').onchange = () => { if (sentences.length) showLeft(); };

// ---------- choosing a voice ----------
const VOICES = [
  ['af_heart', 'Heart', 'Woman, US', 'English'], ['af_bella', 'Bella', 'Woman, US', 'English'], ['af_nicole', 'Nicole', 'Woman, US', 'English'],
  ['bf_emma', 'Emma', 'Woman, UK', 'English'], ['am_michael', 'Michael', 'Man, US', 'English'], ['am_fenrir', 'Fenrir', 'Man, US', 'English'],
  ['am_puck', 'Puck', 'Man, US', 'English'], ['bm_george', 'George', 'Man, UK', 'English'],
  ['hf_alpha', 'Alpha', 'Woman', 'हिन्दी'], ['hf_beta', 'Beta', 'Woman', 'हिन्दी'], ['hm_omega', 'Omega', 'Man', 'हिन्दी'], ['hm_psi', 'Psi', 'Man', 'हिन्दी'],
  ['mn_thoibi', 'Thoibi', 'Woman', 'ꯃꯤꯇꯩꯂꯣꯟ (Manipuri)'], ['mn_chaoba', 'Chaoba', 'Man', 'ꯃꯤꯇꯩꯂꯣꯟ (Manipuri)'],
  ['ef_dora', 'Dora', 'Woman', 'Español'], ['em_alex', 'Alex', 'Man', 'Español'], ['ff_siwis', 'Siwis', 'Woman', 'Français'],
  ['if_sara', 'Sara', 'Woman', 'Italiano'], ['im_nicola', 'Nicola', 'Man', 'Italiano'],
  ['pf_dora', 'Dora', 'Woman', 'Português'], ['pm_alex', 'Alex', 'Man', 'Português'],
].filter(v => v[0] === 'af_heart').reduce((list, v) => [...list, v], [['browser', 'Browser voice', 'Instant, no download', 'English']]); // the browser's own voice first (the default), then Heart; other languages: updating soon
const SAMPLES = { a: 'Hello. This is how your text will sound.', b: 'Hello. This is how your text will sound.', h: 'नमस्ते। आपका लेख ऐसा सुनाई देगा।', m: 'ꯈꯨꯔꯨꯝꯖꯔꯤ, ꯉꯁꯤ ꯑꯩꯈꯣꯏꯅ ꯐꯖꯔꯕ ꯋꯥꯔꯤ ꯑꯃ ꯇꯥꯁꯤ꯫',
  e: 'Hola. Así sonará su texto.', f: 'Bonjour. Voici comment sonnera votre texte.', i: 'Ciao. Ecco come suonerà il testo.', p: 'Olá. É assim que o seu texto vai soar.' };
const sample = new Audio();
let sampling = 0;
async function playSample(id, button) {
  if (id === 'browser') { if (!synth) return; sample.pause(); synth.cancel(); const u = new SpeechSynthesisUtterance(SAMPLES.a), v = browserVoice(); if (v) u.voice = v; synth.resume(); synth.speak(u); button.textContent = 'Playing'; u.onend = () => { button.textContent = 'Sample'; }; return; }
  const mine = ++sampling;
  sample.pause(); if (playing) pause();
  document.querySelectorAll('.sample').forEach(b => b.textContent = 'Sample');
  button.textContent = 'Loading…';
  try {
    const r = await speakHere('speak', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ words: SAMPLES[id[0]].split(' '), voice: id }) });
    if (!r.ok) throw new Error(r.status);
    const blob = await r.blob();
    if (mine !== sampling) return;
    URL.revokeObjectURL(sample.src); sample.src = URL.createObjectURL(blob);
    await sample.play(); button.textContent = 'Playing';
    sample.onended = () => { button.textContent = 'Sample'; };
  } catch { if (mine === sampling) button.textContent = 'Try again'; }
}
function setVoice(id) {
  if (!VOICES.some(v => v[0] === id)) id = VOICES[0][0];
  const changed = id !== voice;
  voice = id; store.set('voice-web', id); for (const [k, first] of [['hindi', 'h'], ['manipuri', 'm'], ['english', 'ab']]) if (first.includes(id[0])) store.set(k, id);
  $('voice').textContent = VOICES.find(v => v[0] === id)[1];
  document.querySelectorAll('#voiceList li').forEach(li => li.firstChild.setAttribute('aria-pressed', li.dataset.id === id));
  if (changed) { leaned = null; turn++; drop(); loaded = -1; if (playing) speak(); }
}
$('voiceList').append(...VOICES.flatMap(([id, name, about, language], n) => {
  const li = document.createElement('li'), pick = document.createElement('button'), hear = document.createElement('button');
  const title = document.createElement('span'), info = document.createElement('small');
  li.dataset.id = id; title.textContent = name; info.textContent = about;
  pick.className = 'paper'; pick.append(title, info); pick.onclick = () => setVoice(id);
  hear.className = 'sample'; hear.textContent = 'Sample'; hear.setAttribute('aria-label', 'Hear a sample of ' + name);
  hear.onclick = () => playSample(id, hear);
  li.append(pick, hear);
  return VOICES[n - 1]?.[3] === language ? [li] : [el('h3', '', language), li];
}));
$('voice').onclick = () => $('voices').showModal();
$('voices').onclose = () => { sampling++; sample.pause(); document.querySelectorAll('.sample').forEach(b => b.textContent = 'Sample'); };
$('voices').onclick = e => { if (e.target === $('voices')) $('voices').close(); };
setVoice(store.get('voice-web'));

$('autoscroll').onchange = e => { if (e.target.checked) attach(); else $('follow').hidden = true; };
$('follow').onclick = attach;
if (store.get('rate')) $('rate').value = store.get('rate');
if (!$('rate').value) $('rate').value = '1';
const setZoom = z => { zoom = Math.max(0.5, Math.min(3, z)); layout(); pane.style.setProperty('--zoom', zoom); if (isText()) redraw(true); if (playing && following) reveal(); };
$('zoomIn').onclick = () => setZoom(zoom * 1.2);
$('zoomOut').onclick = () => setZoom(zoom / 1.2);
$('zoomFit').onclick = () => setZoom(1);

// Click a sentence to mark it and read from there.
$('pages').onclick = e => {
  const el = e.target.closest('.page');
  if (!el) return;
  const n = Number(el.dataset.n), box = el.getBoundingClientRect(), s = box.width / pages[n].w;
  const x = (e.clientX - box.left) / s, y = (e.clientY - box.top) / s;
  const i = sentences.findIndex(q => q.rects.some(r => r.page === n && x >= r.x0 - 2 && x <= r.x1 + 2 && y >= r.y0 - 2 && y <= r.y1 + 2));
  if (i < 0) return;
  if (sentences[i].ref) $('skipRefs').checked = false;
  go(i); if (!playing) play();
};
// Scrolling by hand stops the page from being pulled back.
for (const box of [scroller, pane]) {
  box.addEventListener('wheel', detach, { passive: true });
  box.addEventListener('touchmove', detach, { passive: true });
  box.addEventListener('pointerdown', e => { if (e.target === box) detach(); }); // scrollbar drag
}
addEventListener('keydown', e => {
  if (['PageUp', 'PageDown', 'Home', 'End', 'ArrowUp', 'ArrowDown'].includes(e.key) && e.target.tagName !== 'SELECT') detach();
  if (document.querySelector('dialog[open]') || e.ctrlKey || e.metaKey || e.altKey || /^(INPUT|SELECT|BUTTON|TEXTAREA)$/.test(e.target.tagName) || !sentences.length) return;
  if (e.key === ' ') { e.preventDefault(); $('play').click(); }
  if (e.key === 'n') { e.preventDefault(); startNote(); }
  if (e.key === 'ArrowLeft') $('prev').click();
  if (e.key === 'ArrowRight') $('next').click();
});
addEventListener('dragover', e => { e.preventDefault(); document.body.classList.add('drop'); });
addEventListener('dragleave', e => { if (!e.relatedTarget) document.body.classList.remove('drop'); });
addEventListener('drop', e => { e.preventDefault(); document.body.classList.remove('drop'); open(e.dataTransfer.files[0]); });
let resizing;
new ResizeObserver(() => { clearTimeout(resizing); resizing = setTimeout(() => { if (document.body.dataset.view === 'reader') { layout(); if (sentences.length && following) reveal(); } }, 120); }).observe(scroller);
openText('', null);

// ---------- account ----------
async function post(action, body = {}) {
  const r = await fetch('/api/' + action, { method: 'POST', headers: { 'X-Paper-Reader': '1' }, body: JSON.stringify(body) });
  if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || 'That did not work. Try again in a moment.');
}
const megabytes = n => n >= 1e9 ? (n / 1e9).toFixed(1) + ' GB' : Math.ceil(n / 1e6) + ' MB';
$('account').onclick = async () => {
  $('meMenu').hidePopover();
  $('accountMessage').textContent = ''; $('accountDialog').showModal();
  try {
    const a = await (await fetch('/api/account')).json();
    $('accountEmail').textContent = a.email; $('deleteForm').hidden = a.owner;
    $('roomText').textContent = a.quota ? `${megabytes(a.used)} of ${megabytes(a.quota)} used` : `${megabytes(a.used)} used`;
    $('roomBar').style.width = a.quota ? Math.min(100, a.used / a.quota * 100) + '%' : 0;
  } catch { $('accountMessage').textContent = 'Your account details could not be loaded.'; }
};
mine.then(a => {
  $('guestPart').hidden = !a.guest; $('userPart').hidden = $('signOut').hidden = a.guest;
  $('meName').textContent = a.guest ? 'Guest' : a.name; $('meEmail').textContent = a.email;
}).catch(() => {});
$('meTheme').onclick = () => { $('meMenu').hidePopover(); $('optionsMenu').showPopover(); };
$('accountDone').onclick = () => $('accountDialog').close();
const say = e => { $('accountMessage').textContent = e.message; };
$('passwordForm').onsubmit = e => {
  e.preventDefault();
  post('password', { password: $('oldPassword').value, new: $('newPassword').value })
    .then(() => { e.target.reset(); $('accountMessage').textContent = 'Password changed. Other browsers have been signed out.'; }, say);
};
$('deleteForm').onsubmit = e => { e.preventDefault(); post('delete', { password: $('deletePassword').value }).then(leave, say); };
$('signOut').onclick = () => saveText().then(papers.flush).then(() => post('signout')).then(leave, say);
function leave() {
  stop();
  for (const k of Object.keys(localStorage)) if (/^reader\.(at|done)\./.test(k)) localStorage.removeItem(k);
  location.assign('../');
}
