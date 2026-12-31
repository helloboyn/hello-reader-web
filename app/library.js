// The home page. Papers and texts are two separate lists, each with its own progress and notes.
import { list, update, remove, store, progress, duration, day, el } from './history.js?v=5842089f';
const $ = id => document.getElementById(id);
let on, openPaper, section = 'papers', filter = 'all', everything = [];

export function setup(actions) {
  on = actions; openPaper = on.open;
  for (const b of document.querySelectorAll('[data-section]')) b.onclick = () => { section = b.dataset.section; filter = 'all'; $('search').value = ''; draw(); on.show(); };
  for (const b of document.querySelectorAll('[data-filter]')) b.onclick = () => { filter = b.dataset.filter; $('search').value = ''; draw(); };
  $('search').oninput = draw;
}
export async function refresh() {
  try { everything = await list(); } catch { everything = []; }
  draw();
}

function draw() {
  const kinds = { papers: everything.filter(p => p.kind !== 'text'), texts: everything.filter(p => p.kind === 'text') };
  for (const b of document.querySelectorAll('[data-section]')) {
    b.setAttribute('aria-current', b.dataset.section === section);
    b.querySelector('.count').textContent = kinds[b.dataset.section].length || '';
  }
  const all = kinds[section], texts = section === 'texts';
  const groups = {
    all, progress: all.filter(p => progress(p) > 0 && progress(p) < 1), done: all.filter(p => progress(p) === 1),
    notes: all.flatMap(p => (p.notes ?? []).map(note => ({ p, note }))),
  };
  for (const b of document.querySelectorAll('[data-filter]')) {
    b.setAttribute('aria-current', b.dataset.filter === filter);
    b.querySelector('.count').textContent = groups[b.dataset.filter].length || '';
  }
  const q = $('search').value.trim().toLowerCase(), has = t => (t || '').toLowerCase().includes(q);
  $('listTitle').textContent = texts ? 'Texts' : 'Papers';
  const notes = filter === 'notes';
  const items = notes ? groups.notes.filter(n => has(n.note.text) || has(n.note.quote) || has(n.p.name)) : groups[filter].filter(p => has(p.name) || has(p.author));
  $('search').placeholder = notes ? 'Search notes' : texts ? 'Search texts' : 'Search papers';
  $('list').replaceChildren(...items.map(notes ? noteRow : paperRow));
  $('none').hidden = items.length > 0;
  $('none').textContent = q ? `Nothing matches "${$('search').value.trim()}".` : {
    all: texts ? 'Texts you write or paste under Text to speech are saved here.' : 'PDFs you add are saved here, with your place in each one.',
    progress: `${texts ? 'Texts' : 'Papers'} you have started will appear here.`, done: `${texts ? 'Texts' : 'Papers'} you have heard to the end will appear here.`,
    notes: texts ? 'Open a text and choose Add note to keep a thought next to the sentence it is about.' : 'Open a paper and choose Add note to keep a thought next to the sentence it is about.',
  }[filter];
  const last = all.find(p => progress(p) > 0 && progress(p) < 1);
  $('resume').hidden = !last || filter !== 'all' || !!q;
  if (last) {
    $('resumeName').textContent = last.name;
    $('resumeInfo').textContent = left(last);
    $('resumeGo').onclick = () => openPaper(last);
    thumb($('resumeThumb'), last.kind === 'text' ? {} : last);
  }
}
const left = p => p.chars ? `${duration(p.chars * (1 - progress(p)), Number(store.get('rate')) || 1)} left` : `${Math.round(progress(p) * 100)}% read`;
function thumb(img, p) { img.hidden = !p.thumb; if (p.thumb) img.src = p.thumb; }

function paperRow(p) {
  const text = p.kind === 'text', img = text ? 'Aa' : el('img', 'thumb');
  if (!text) { img.alt = ''; thumb(img, p); }
  const done = progress(p), bar = el('span', 'bar'), fill = el('i');
  fill.style.width = done * 100 + '%'; bar.append(fill);
  const info = [text ? `Text, ${(p.words ?? 0).toLocaleString()} words` : p.author, !text && p.pages && `${p.pages} ${p.pages === 1 ? 'page' : 'pages'}`, p.notes?.length && `${p.notes.length} ${p.notes.length === 1 ? 'note' : 'notes'}`].filter(Boolean).join(', ');
  const main = el('button', 'open', el('span', text ? 'cover letters' : 'cover', img),
    el('span', 'names', el('b', '', p.name), el('small', '', info || 'PDF')),
    el('span', 'progress', bar, el('small', '', done === 1 ? 'Finished' : done ? left(p) : p.chars ? duration(p.chars) : 'Not started')),
    el('small', 'when', day(p.opened)));
  main.onclick = () => openPaper(p);
  const rename = el('button', 'quiet', 'Rename'), del = el('button', 'quiet', 'Remove');
  rename.onclick = () => ask(p, true); del.onclick = () => ask(p, false);
  return el('li', '', main, el('span', 'acts', rename, del));
}
function noteRow({ p, note }) {
  const main = el('button', 'open note', el('span', 'names', el('b', '', note.text || 'Bookmark'), el('q', '', note.quote), el('small', '', note.page && p.kind !== 'text' ? `${p.name}, page ${note.page}` : p.name)));
  main.onclick = () => openPaper(p, note.at);
  return el('li', '', main);
}

function ask(p, rename) {
  const d = $('ask');
  $('askTitle').textContent = `${rename ? 'Rename' : 'Remove this'} ${p.kind === 'text' ? 'text' : 'paper'}${rename ? '' : '?'}`;
  $('askText').textContent = rename ? '' : `"${p.name}"${p.notes?.length ? ' and its notes' : ''} will be deleted from your library.${p.kind === 'text' ? '' : ' The original on your computer is not touched.'}`;
  $('askInput').hidden = !rename; $('askInput').value = p.name;
  $('askYes').textContent = rename ? 'Rename' : 'Remove';
  d.returnValue = '';
  d.onclose = async () => {
    if (d.returnValue !== 'yes') return;
    const name = $('askInput').value.trim();
    if (!rename) { await remove(p.id); store.drop('at.' + p.id); store.drop('done.' + p.id); on.removed(p.id); }
    else if (name) { await update(p.id, { name }); on.renamed(p.id, name); }
    refresh();
  };
  d.showModal();
  if (rename) $('askInput').select();
}
