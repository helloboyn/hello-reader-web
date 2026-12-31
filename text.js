// Turns PDF text items into sentences, each with the rectangles it covers on the page.
const median = a => a.length ? [...a].sort((x, y) => x - y)[a.length >> 1] : 0;
const ABBREV = /(?:\b(?:al|Figs?|Eqs?|Secs?|Refs?|Tabs?|Nos?|vs|cf|e\.g|i\.e|Dr|Mr|Mrs|Ms|Prof|St|approx|resp|Vol|pp?)|\b[A-Z])\.$/;
const PREFIX = /\b(?:self|non|multi|pre|post|semi|cross|co|well|high|low|long|short|end|state|real|large|small)-$/i;
const MAX = 260; // keeps each clip quick to make for the voice model

// ---------- words cut in two by the end of a line ----------
const HEAD = /([\p{L}\p{M}\d][\p{L}\p{M}\d‐‑-]*)?[\p{L}\p{M}\d][-‐‑\u00ad]\s*$/u, TAIL = /^\s*([\p{L}\p{M}\d]+)/u;
const plain = s => s.replace(/\u00ad/g, '').replace(/[‐‑]/g, '-').toLowerCase();
// Every word written whole somewhere in the text; the halves of cut words are left out.
const wholeWords = text => new Set(plain(text.replace(/\S+[-‐‑\u00ad][^\S\n]*\n\s*\S+/g, ' '))
  .match(/[\p{L}\p{M}\d]+(?:-[\p{L}\p{M}\d]+)*/gu));
// before ends one line and after starts the next. Returns '' to join the halves, '-' to join them and keep
// the hyphen (GPT-4, low-resource), or null when they are separate words.
function joint(before, after, known) {
  const head = before.match(HEAD)?.[0].trimEnd(), tail = after.match(TAIL)?.[1];
  if (!head || !tail) return null;
  if (head.endsWith('\u00ad')) return '';
  const a = plain(head).slice(0, -1), b = plain(tail);
  if (known.has(a + b)) return '';
  if (known.has(a + '-' + b)) return '-';
  if (/^(and|or|to)$/.test(b)) return null; // "pre- and post-training"
  if (/\d$/.test(a) && /^\d/.test(b)) return null;
  if (/\d$/.test(a) || /^[\p{Lu}\d]/u.test(tail) || PREFIX.test(a + '-')) return '-';
  const last = a.split('-').pop();
  return last !== a && known.has(last) && known.has(b) ? '-' : ''; // "state-of-the-" + "art"
}
// Adds text (with its sources) to a block, mending a word cut at the seam.
function append(b, next, known) {
  const mend = joint(b.text, next.text, known);
  if (mend !== null) {
    const n = b.text.trimEnd().length - (mend ? 0 : 1);
    b.text = b.text.slice(0, n); b.src.length = b.off.length = n;
  } else if (!b.text.endsWith(' ')) push(b, next.src[0], ' ', 0);
  const skip = mend === null ? 0 : next.text.length - next.text.trimStart().length;
  b.text += next.text.slice(skip);
  for (let i = skip; i < next.src.length; i++) { b.src.push(next.src[i]); b.off.push(next.off[i]); }
}

// items: [{str, x, y, w, h, page}] in reading order; y is the baseline, page units.
function toLines(items) {
  const lines = [];
  let cur = null;
  for (const it of items) {
    if (!it.str.trim()) { if (cur && cur.text && !cur.text.endsWith(' ')) push(cur, it, ' ', 0); continue; }
    const same = cur && cur.page === it.page &&
      Math.abs(it.y - cur.y) < 0.6 * Math.max(cur.h, it.h) && it.x > cur.right - cur.h && it.x < cur.right + 4 * cur.h;
    if (!same) {
      cur = { page: it.page, x: it.x, right: it.x, y: it.y, h: it.h, heights: [], text: '', src: [], off: [] };
      lines.push(cur);
    } else if (it.x - cur.right > 0.15 * it.h && !cur.text.endsWith(' ')) push(cur, it, ' ', 0);
    for (let i = 0; i < it.str.length; i++) push(cur, it, it.str[i], i);
    for (let i = 0; i < it.str.length; i += 4) cur.heights.push(it.h);
    cur.right = Math.max(cur.right, it.x + it.w);
    cur.h = median(cur.heights);
    if (it.h >= cur.h * 0.95) cur.y = it.y; // keep the baseline off sub/superscripts
  }
  return lines;
}
function push(o, src, ch, off) { o.text += ch; o.src.push(src); o.off.push(off); }

function dropFurniture(lines, sizes) {
  const key = l => l.text.replace(/\d+/g, '#').trim();
  const edge = l => l.y < sizes[l.page].h * 0.08 || l.y > sizes[l.page].h * 0.92;
  const seen = new Map();
  for (const l of lines) if (edge(l)) {
    if (!seen.has(key(l))) seen.set(key(l), new Set());
    seen.get(key(l)).add(l.page);
  }
  return lines.filter(l => !(edge(l) && (/^\W*\d+\W*$/.test(l.text) || seen.get(key(l)).size >= 3)));
}

function markReferences(lines, body) {
  let start = -1;
  lines.forEach((l, i) => {
    if (i > lines.length * 0.25 && /^(\d+\.?\s*|[IVX]+\.\s*)?(references|bibliography|literature cited)\s*$/i.test(l.text.trim())) start = i;
  });
  if (start < 0) return;
  const head = lines[start].h;
  for (let i = start; i < lines.length; i++) {
    // An appendix heading of the same size ends the reference list.
    if (i > start && head > body * 1.08 && lines[i].h >= head * 0.97 && /[A-Za-z]{3}/.test(lines[i].text)) break;
    lines[i].ref = true;
  }
}

function toBlocks(lines, known) {
  const blocks = [];
  let b = null, prev = null;
  for (const l of lines) {
    let fresh = !b;
    if (b) {
      const sized = Math.abs(l.h - prev.h) > 0.12 * prev.h;
      const dy = l.y - prev.y;
      const jump = l.page !== prev.page || dy < -prev.h || l.x > prev.right;
      fresh = sized || !!l.ref !== b.ref || (jump ? !/^[\p{Ll}(]/u.test(l.text.trim()) || /[.!?:]\s*$/.test(prev.text) : dy > 1.9 * prev.h);
    }
    if (fresh) blocks.push(b = { text: '', src: [], off: [], ref: !!l.ref, h: l.h });
    append(b, l, known);
    prev = l;
  }
  return blocks;
}

// Drops words that belong to drawings, and rejoins a sentence that a figure or footnote cut in two.
function tidy(blocks, body, known) {
  const small = b => b.h < 0.95 * body;
  const label = b => b.h < 0.92 * body && b.text.trim().split(/\s+/).length < 6 &&
    !/[.!?:]\s*$/.test(b.text) && !/^\s*(fig|tab|alg|abstract|keywords)/i.test(b.text);
  const kept = blocks.filter(b => !label(b));
  for (let i = 0; i < kept.length; i++) {
    const b = kept[i];
    if (b.ref || Math.abs(b.h - body) > 0.05 * body || /[.!?:]["”’)\]]*\s*$/.test(b.text)) continue;
    let j = i + 1;
    while (j < kept.length && j < i + 8 && small(kept[j])) j++;
    const c = kept[j];
    if (j === i + 1 || !c || c.ref || Math.abs(c.h - body) > 0.05 * body || !/^\s*\p{Ll}/u.test(c.text)) continue;
    append(b, c, known);
    kept.splice(j, 1); i--;
  }
  return kept;
}

function split(text) {
  const out = [];
  let start = 0;
  const re = /[.!?]["'”’)\]]*\s+(?=["'“‘(\[]?[\p{Lu}\d])|[。！？]|[।॥꯫꫱]\s*/gu;
  for (let m; (m = re.exec(text));) {
    const end = m.index + m[0].length;
    if (ABBREV.test(text.slice(start, m.index + 1))) continue;
    out.push([start, end]); start = end;
  }
  if (start < text.length) out.push([start, text.length]);
  return out.flatMap(([a, z]) => {
    const parts = [];
    while (z - a > MAX) {
      const s = text.slice(a, a + MAX);
      let cut = Math.max(s.lastIndexOf(', '), s.lastIndexOf('; '), s.lastIndexOf(': ')) + 1;
      if (cut < MAX / 3) cut = s.lastIndexOf(' ');
      if (cut < 1) cut = MAX;
      parts.push([a, a + cut]); a += cut;
    }
    parts.push([a, z]);
    return parts;
  });
}

function rects(block, a, z) {
  const out = [];
  for (let i = a; i < z; i++) {
    const it = block.src[i];
    if (block.text[i] === ' ') continue;
    const unit = it.w / it.str.length;
    const x0 = it.x + unit * block.off[i], x1 = x0 + unit;
    const r = out[out.length - 1];
    if (r && r.page === it.page && Math.abs(r.base - it.y) < 0.6 * Math.max(r.h, it.h) && x0 > r.x1 - r.h && x0 < r.x1 + 4 * r.h) {
      r.x1 = Math.max(r.x1, x1); r.y0 = Math.min(r.y0, it.y - 0.85 * it.h); r.y1 = Math.max(r.y1, it.y + 0.25 * it.h);
    } else out.push({ page: it.page, base: it.y, h: it.h, x0, x1, y0: it.y - 0.85 * it.h, y1: it.y + 0.25 * it.h });
  }
  return out;
}

// The words to speak, each with where it sits on the page. Citation numbers and note marks are left out.
// raw -> [{say, a, z}], where a and z are positions in raw.
function tokens(raw) {
  const blank = m => ' '.repeat(m.length), words = [];
  raw = raw.replace(/\[\s*\d+(?:\s*[,–-]\s*\d+)*\s*\]/g, blank).replace(/[∗*†‡§¶]/g, ' ');
  for (const m of raw.matchAll(/\S+/g)) {
    const last = words[words.length - 1];
    if (last && /^[.,;:!?)\]]+$/.test(m[0])) { last.say += m[0]; continue; } // left behind by a citation
    if (last && /^[\d(]/.test(m[0])) last.say = last.say
      .replace(/\bFigs?\.$/, 'Figure').replace(/\bEqs?\.$/, 'Equation').replace(/\bSecs?\.$/, 'Section');
    words.push({ say: m[0].replace(/^al\.(?=,?$)/, 'al'), a: m.index, z: m.index + m[0].length });
  }
  for (const w of words) w.say = w.say.replace(/[\uE000\u00ad]/g, '');
  return words.filter(w => w.say);
}
const toWords = (block, a, z) => tokens(block.text.slice(a, z)).map(w => ({ say: w.say, rects: rects(block, a + w.a, a + w.z) }));

// sizes: [{w, h}] per page. Returns [{words: [{say, rects}], rects, size, ref, say, head}].
export function toSentences(items, sizes) {
  const lines = dropFurniture(toLines(items), sizes);
  const body = median(lines.flatMap(l => l.heights));
  markReferences(lines, body);
  const known = wholeWords(lines.map(l => l.text).join('\n'));
  const out = [];
  for (const b of tidy(toBlocks(lines, known), body, known)) for (const [a, z] of split(b.text)) {
    const words = toWords(b, a, z), say = words.map(w => w.say).join(' ');
    if (/\p{L}[\p{L}\p{M}]/u.test(say)) out.push({
      words, rects: rects(b, a, z), size: say.length, ref: b.ref, say,
      head: b.h > 1.1 * body && words.length < 14 && b.text.length < 120,
    });
  }
  return out;
}

// Marks the gap inside each cut word with \uE000, which is not a space and is never spoken. The length stays
// the same, so positions still match what was typed.
const mendText = (text, known) => text.replace(/([-‐‑\u00ad])([^\S\n]*(?:\n[^\S\n]*)?)(?=[\p{L}\d])/gu, (m, hyphen, gap, i) => {
  if (!gap) return m;
  const mend = joint(text.slice(Math.max(0, i - 60), i + 1), text.slice(i + m.length, i + m.length + 60), known);
  // Without a line break, join only when the whole word is used elsewhere in the text.
  if (mend === null || !gap.includes('\n') && !known.has(plain(text.slice(Math.max(0, i - 60), i).match(/[\p{L}\p{M}\d‐‑-]*$/u)[0] + mend + text.slice(i + m.length).match(TAIL)[1]))) return m;
  return (mend ? '-' : '\uE000') + '\uE000'.repeat(gap.length);
});

// Plain text for the editor. Returns [{words: [{say, a, z}], a, z, size, ref, say, head}];
// a and z are positions in the text, so the highlight always lands on what was typed.
export function textSentences(text) {
  const blocks = [], out = [], known = wholeWords(text);
  let open = false;
  for (const m of text.matchAll(/[^\n]+/g)) {
    const line = m[0].trim(), a = m.index, z = a + m[0].length;
    if (!line) { open = false; continue; }
    const last = blocks[blocks.length - 1];
    // Text copied from a PDF or email often has a line break inside a sentence; those are joined.
    if (open && last.z === a - 1) last.z = z; else blocks.push({ a, z });
    open = /[\p{L}\p{M}\d][-‐‑\u00ad]$/u.test(line) || line.length > 40 && !/[.!?:。！？।꯫]["'”’)\]]*$/.test(line);
  }
  for (const b of blocks) {
    const flat = mendText(text.slice(b.a, b.z), known).replace(/\s/g, ' ');
    const title = flat.trim().length < 80 && !/[.!?:;,。！？।꯫]["'”’)\]]*\s*$/.test(flat);
    for (const [a, z] of split(flat)) {
      const words = tokens(flat.slice(a, z)).map(w => ({ say: w.say, a: b.a + a + w.a, z: b.a + a + w.z }));
      const say = words.map(w => w.say).join(' ');
      if (/[\p{L}\p{N}]/u.test(say)) out.push({ words, a: words[0].a, z: words[words.length - 1].z, size: say.length, ref: false, say, head: title });
    }
  }
  return out;
}
