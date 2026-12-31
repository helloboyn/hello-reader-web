// Plays the samples on the front page and lights up each word, and its bar, as it is spoken.
const $ = id => document.getElementById(id);
const audio = new Audio(), langs = [...document.querySelectorAll('.langs button')];
const all = fetch('audio/starts.json').then(r => r.json());
let clip = 'en', loaded = null, times = [], bars = [];
const words = id => [...$(id === 'page' ? 'leaf' : 'line-' + id).querySelectorAll('.w')];

function pick(id) {
  clip = id;
  langs.forEach(b => { b.setAttribute('aria-pressed', b.dataset.voice === id); $('line-' + b.dataset.voice).hidden = b.dataset.voice !== id; });
  bars = words(id).map((w, i) => {
    const bar = document.createElement('i'); // longer words hang lower
    bar.style.height = Math.min(118, 26 + w.textContent.length * 9 + (i * 37 % 17)) + 'px';
    return bar;
  });
  $('hang').replaceChildren(...bars);
}
function draw() {
  const on = !audio.paused && !audio.ended, page = loaded === 'page';
  $('hear').classList.toggle('on', on && !page); $('hearPage').classList.toggle('on', on && page);
  $('hear').setAttribute('aria-label', on && !page ? 'Pause' : 'Hear this sentence'); $('hearPage').setAttribute('aria-label', on && page ? 'Pause' : 'Hear this page');
  let now = -1;
  if (loaded && audio.currentTime > 0 && !audio.ended) { now = times.length - 1; while (now > 0 && times[now] > audio.currentTime) now--; }
  document.querySelectorAll('.w.lit').forEach(w => w.classList.remove('lit'));
  if (now >= 0) words(loaded)[now]?.classList.add('lit');
  bars.forEach((b, i) => { b.className = page || loaded !== clip || now < 0 ? '' : i === now ? 'now' : i < now ? 'past' : ''; });
  if (on) requestAnimationFrame(draw);
}
async function hear(id) {
  if (loaded === id && !audio.ended) return audio.paused ? audio.play() : audio.pause();
  loaded = id; audio.src = `audio/${id}.wav`;
  const playing = audio.play();
  times = (await all)[id];
  await playing;
}
const safely = id => hear(id).catch(e => { if (e.name !== 'AbortError') draw(); });
langs.forEach(b => { b.onclick = () => { if (b.dataset.voice !== clip) { pick(b.dataset.voice); loaded = null; } safely(clip); }; });
$('hear').onclick = () => safely(clip); $('hearPage').onclick = () => safely('page');
for (const e of ['play', 'playing', 'pause', 'ended']) audio.addEventListener(e, draw);
$('menu').onclick = () => { const on = document.body.classList.toggle('menu'); $('menu').setAttribute('aria-expanded', on); };
$('mainNav').onclick = () => { document.body.classList.remove('menu'); $('menu').setAttribute('aria-expanded', false); };
pick('en');
