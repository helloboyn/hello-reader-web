// The website gives each screen its own address: text/, paper/, papers/ and texts/.
// It follows what the app shows, and Back and Forward move between screens.
const root = new URL('../', import.meta.url).href, $ = id => document.getElementById(id);
const section = () => document.querySelector('[data-section][aria-current="true"]')?.dataset.section || 'papers';
function where() {
  const v = document.body.dataset.view;
  return v === 'shelf' ? section() : v === 'reader' ? 'paper' : 'text';
}
const asked = () => location.href.slice(root.length).split(/[/?#]/)[0];
let moving = false;
function follow() {
  if (moving) return;
  const now = where();
  if (now !== asked()) history.pushState(null, '', root + now + '/');
}
function go(name) {
  moving = true;
  if (name === 'papers' || name === 'texts') document.querySelector(`[data-section="${name}"]`)?.click();
  else if (name === 'paper') { if (!$('now').hidden && document.body.dataset.view !== 'reader') $('now').click(); else if ($('now').hidden) document.querySelector('[data-section="papers"]')?.click(); }
  else $('paste').click();
  // After the screen has changed (the observers run first): name where it ended up, without a new history step,
  // so Back and Forward keep working when paper/ has nothing open and falls back to Papers.
  queueMicrotask(() => { moving = false; if (where() !== asked()) history.replaceState(null, '', root + where() + '/'); });
}
new MutationObserver(follow).observe(document.body, { attributes: true, attributeFilter: ['data-view'] });
for (const b of document.querySelectorAll('[data-section]')) new MutationObserver(follow).observe(b, { attributes: true, attributeFilter: ['aria-current'] });
addEventListener('popstate', () => go(asked()));
// Opening an address goes to that screen. A paper is not kept open between visits, so paper/ starts at Papers.
setTimeout(() => { const a = asked(); if (a && a !== where()) go(a); else history.replaceState(null, '', root + where() + '/'); }, 0);
