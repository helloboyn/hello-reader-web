// Reads English text aloud with the browser's own voice and lights up each word as it is spoken.
const box = document.getElementById('tryText'), show = document.getElementById('tryShow'), go = document.getElementById('tryGo'), note = document.getElementById('tryNote');
const say = window.speechSynthesis;
if (!say) { go.disabled = true; note.textContent = 'This browser cannot speak. Try Chrome, Edge or Safari.'; }
let words = [];
function voice() {
  const v = say.getVoices().filter(v => v.lang.startsWith('en'));
  return v.find(v => /natural|neural|google|samantha|daniel/i.test(v.name)) || v[0];
}
function stop() { say.cancel(); show.hidden = true; box.hidden = false; go.textContent = 'Read aloud'; }
go.onclick = () => {
  if (say.speaking) return stop();
  const text = box.value.trim(); if (!text) return box.focus();
  show.replaceChildren(); words = [];
  for (const m of text.matchAll(/\S+|\s+/g)) {
    if (/^\s/.test(m[0])) { show.append(m[0]); continue; }
    const w = document.createElement('span'); w.className = 'w'; w.textContent = m[0]; w.dataset.at = m.index;
    show.append(w); words.push(w);
  }
  box.hidden = true; show.hidden = false;
  const u = new SpeechSynthesisUtterance(text); u.lang = 'en-US'; u.voice = voice() || null; u.rate = 1;
  u.onboundary = e => {
    if (e.name && e.name !== 'word') return;
    let now = words.findLast(w => +w.dataset.at <= e.charIndex);
    words.forEach(w => w.classList.toggle('lit', w === now));
    now?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  };
  u.onend = u.onerror = stop;
  say.speak(u); go.textContent = 'Stop';
};
say?.getVoices(); // starts loading the voices
