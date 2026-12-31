// Papers, texts, notes and reading positions, kept in this browser (IndexedDB) on the public website.
// It has the same exports as the server version of history.js, so app.js works unchanged.
// paper: {id, name, kind, total, chars, words, pages, size, author, added, opened, thumb, notes, at, done}
const KEYS = ['name', 'kind', 'total', 'chars', 'words', 'pages', 'size', 'author', 'added', 'opened', 'thumb', 'notes', 'at', 'done', 'named'];
const base = new Promise((yes, no) => {
  const ask = indexedDB.open('hello-reader-app', 1);
  ask.onupgradeneeded = () => { ask.result.createObjectStore('papers', { keyPath: 'id' }); ask.result.createObjectStore('files'); };
  ask.onsuccess = () => yes(ask.result); ask.onerror = () => no(ask.error);
});
async function db(stores, mode, act) {
  const work = (await base).transaction(stores, mode), ask = act(...[stores].flat().map(s => work.objectStore(s)));
  return new Promise((yes, no) => { work.oncomplete = () => yes(ask?.result); work.onerror = work.onabort = () => no(work.error); });
}
const read = id => db('papers', 'readonly', s => s.get(id));

export const account = Promise.resolve({ id: 'guest', name: 'Guest', email: '', owner: false, guest: true, used: 0, quota: 0 });
export async function update(id, change) {
  const meta = await read(id);
  if (!meta) return null;
  const next = { ...meta };
  for (const k of KEYS) if (k in change && k !== 'kind') next[k] = change[k];
  await db('papers', 'readwrite', s => s.put(next));
  return next;
}
export const remove = id => db(['papers', 'files'], 'readwrite', (p, f) => { p.delete(id); f.delete(id); });
async function put({ id, name, kind }, file) {
  const meta = await read(id) ?? { id, name, kind };
  await db(['papers', 'files'], 'readwrite', (p, f) => { f.put(file, id); p.put(meta); });
}
export async function save({ file, ...paper }, known) {
  if (!known) await put(paper, file);
  return update(paper.id, paper);
}
export async function saveText({ id, name, kind, at, done, filename, file, ...rest }, text) {
  await put({ id, name, kind }, new Blob([text], { type: 'text/plain' }));
  if (!await update(id, { name, ...rest })) throw new Error('missing');
}
export async function load(p) {
  const blob = await db('files', 'readonly', s => s.get(p.id));
  if (!blob) throw new Error('missing');
  return new File([blob], p.name + (p.kind === 'text' ? '.txt' : '.pdf'), { type: p.kind === 'text' ? 'text/plain' : 'application/pdf' });
}

const waiting = new Map();
let timer;
export function place(id, change) {
  if ('at' in change) store.set('at.' + id, change.at);
  if ('done' in change) change.done ? store.set('done.' + id, 1) : store.drop('done.' + id);
  waiting.set(id, { ...waiting.get(id), ...change });
  timer ??= setTimeout(flush, 3000);
}
export async function flush() {
  clearTimeout(timer); timer = undefined;
  const all = [...waiting]; waiting.clear();
  await Promise.all(all.map(([id, change]) => update(id, change).catch(() => {})));
}
addEventListener('pagehide', () => { flush(); });
export async function get(id) {
  await flush();
  const p = await read(id);
  if (!p) { store.drop('at.' + id); store.drop('done.' + id); } // new here, so it starts at the beginning
  return p ?? null;
}
// Asks the browser not to clear the library when space runs low.
navigator.storage?.persist?.().catch(() => {});
export async function list() {
  await flush();
  return (await db('papers', 'readonly', s => s.getAll())).sort((a, b) => (b.opened ?? 0) - (a.opened ?? 0));
}
export async function moveOld() { return 0; }

// Small settings and reading positions.
export const store = {
  get(k) { try { return localStorage.getItem('reader.' + k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem('reader.' + k, v); } catch { /* private mode */ } },
  drop(k) { try { localStorage.removeItem('reader.' + k); } catch { /* private mode */ } },
};
export function progress(p) {
  if (store.get('done.' + p.id)) return 1;
  return p.total > 1 ? Math.min(1, (Number(store.get('at.' + p.id)) || 0) / (p.total - 1)) : 0;
}
export function duration(chars, rate = 1) { // the voice speaks about 14.5 characters a second
  const min = Math.round(chars / 14.5 / 60 / rate);
  return min < 1 ? 'under a minute' : min < 60 ? `${min} min` : `${Math.floor(min / 60)} h ${min % 60} min`;
}
export const day = t => new Date(t).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
export function el(tag, cls, ...kids) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  n.append(...kids);
  return n;
}
