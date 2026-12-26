'use strict';
const api = window.podium;
const $ = s => document.querySelector(s);
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const mmss = ms => { const s = Math.floor(Math.abs(ms) / 1000); return String(Math.floor(s / 60)).padStart(2, '0') + ':' + String(s % 60).padStart(2, '0'); };
const isMac = api.platform === 'darwin';

let st = null, mode = '', settings = {};
let curWv = null, nxtWv = null, wvUrl = '';
let lastIndex = -1, lastNoteKey = '';
let typed = '';
let tool = null, penColor = '#ff3b30', drawing = false;
let fontSize = 30, autoScroll = null, autoSpeed = 2;
let editing = false;
let showStart = Date.now(), timerOffset = 0;
let recState = 'idle', recInfo = null;
let mic = null, mr = null, chain = Promise.resolve(), meterRaf = 0, audioCtx = null;

/* ------------------------------------------------------------------ webviews */
function makeWebview(box, role) {
  const wv = document.createElement('webview');
  wv.setAttribute('partition', 'deck');
  wv.setAttribute('src', st.deck.url);
  wv.addEventListener('dom-ready', () => api.invoke('webview:register', { role, id: wv.getWebContentsId() }));
  box.prepend(wv);
  return wv;
}
function ensureWebviews() {
  if (!st.deck || wvUrl === st.deck.url) return;
  wvUrl = st.deck.url;
  curWv = makeWebview($('#curBox'), 'current');
  nxtWv = makeWebview($('#nxtBox'), 'next');
}

/* ------------------------------------------------------------------ rendering */
function render() {
  ensureWebviews();
  $('#sn').textContent = st.index + 1;
  $('#sc').textContent = st.count || '–';
  $('#curFit').style.setProperty('--ar', st.aspect);
  $('#nxtFit').style.setProperty('--ar', st.aspect);
  const lay = settings.layout || {};
  $('#body').classList.toggle('nonext', lay.next === false);
  $('#body').classList.toggle('nonotes', lay.notes === false);
  $('#endcard').hidden = !(st.count && st.index >= st.count - 1);
  $('#blankTag').textContent = st.blank ? (st.blank === '#000' ? '· screen is black' : '· screen is white') : '';
  $('#blackBtn').classList.toggle('on', st.blank === '#000');
  $('#whiteBtn').classList.toggle('on', st.blank === '#fff');
  $('#swapBtn').style.display = mode === 'play' ? '' : 'none';
  const chip = { play: 'Playing', rehearse: 'Rehearsal', record: 'Record' }[mode] || '';
  $('#modechip').textContent = chip;
  $('#modechip').className = 'modechip ' + mode;

  const note = st.notes[st.index];
  const key = st.index + '|' + (note ? note.kind + note.v : '');
  if (key !== lastNoteKey && !editing) {
    lastNoteKey = key;
    $('#notes').innerHTML = renderNote(note);
    if (st.index !== lastIndex) $('#notes').scrollTop = 0;
  }
  $('#edited').textContent = note && note.edited ? '· edited in Podium' : '';
  lastIndex = st.index;
  renderNav();
  renderRecCtl();
}

const ALLOWED = new Set(['P', 'BR', 'B', 'STRONG', 'I', 'EM', 'U', 'UL', 'OL', 'LI', 'SPAN', 'MARK', 'SMALL', 'SUB', 'SUP', 'H3', 'H4']);
function sanitize(html) {
  const doc = new DOMParser().parseFromString('<div>' + html + '</div>', 'text/html');
  const walk = node => [...node.childNodes].map(n => {
    if (n.nodeType === 3) return esc(n.textContent);
    if (n.nodeType !== 1) return '';
    const inner = walk(n);
    if (!ALLOWED.has(n.tagName)) return inner;
    const t = n.tagName.toLowerCase();
    const cls = n.classList.contains('opt') ? ' class="opt"' : '';
    return t === 'br' ? '<br>' : `<${t}${cls}>${inner}</${t}>`;
  }).join('');
  return walk(doc.body.firstChild);
}
function textToHtml(t) {
  return t.split(/\n\s*\n/).map(p => p.trim()).filter(Boolean).map(p => '<p>' + esc(p).replace(/\n/g, '<br>') + '</p>').join('');
}
function htmlToText(html) {
  const doc = new DOMParser().parseFromString('<div>' + html + '</div>', 'text/html');
  const root = doc.body.firstChild;
  const blocks = [...root.querySelectorAll('p,li')];
  if (!blocks.length) return root.textContent.replace(/\s+/g, ' ').trim();
  return blocks.map(b => b.textContent.replace(/\s+/g, ' ').trim()).filter(Boolean).join('\n\n');
}
function renderNote(n) {
  if (!n || !n.v || !n.v.trim()) return '<p class="empty">No script for this slide. Click the pencil to write one.</p>';
  return n.kind === 'text' ? textToHtml(n.v) : sanitize(n.v);
}
function setFont(px) {
  fontSize = Math.max(16, Math.min(80, px));
  $('#notes').style.fontSize = fontSize + 'px';
  $('#nedit').style.fontSize = Math.min(fontSize, 24) + 'px';
}

/* ------------------------------------------------------------------ navigator & help */
function renderNav() {
  if ($('#navOv').hidden) return;
  $('#navGrid').innerHTML = (st.titles || []).map((t, i) => `<button data-i="${i}" class="${i === st.index ? 'on' : ''}"><span class="n">${i + 1}</span><span>${esc(t)}</span></button>`).join('')
    || '<p style="color:var(--muted)">This page does not expose separate slides. Use ← → to move.</p>';
}
const KEYS = [
  ['Next slide / build', ['→', 'Space']], ['Previous', ['←']], ['First / last slide', ['Home', 'End']],
  ['Go to slide', ['number', 'Enter']], ['Slide navigator', ['G']], ['Black / white screen', ['B', 'W']],
  ['Laser pointer', ['L']], ['Pen', ['I']], ['Clear drawings', ['E']],
  ['Scroll script', ['↑', '↓']], ['Auto-scroll script', ['A']], ['Scroll speed', ['[', ']']],
  ['Script text size', ['+', '−']], ['Reset timer', ['R']], ['Switch displays', ['X']],
  ['Start / stop recording', ['⇧', 'R']], ['Pause / resume recording', ['⇧', 'P']], ['End show', ['Esc']]
];
$('#keys').innerHTML = KEYS.map(([a, k]) => `<div><span>${a}</span><span>${k.map(x => `<kbd>${x}</kbd>`).join('')}</span></div>`).join('');
function closeOverlays() { ['#navOv', '#helpOv'].forEach(s => $(s).hidden = true); }
function anyOverlay() { return !$('#navOv').hidden || !$('#helpOv').hidden || !$('#doneOv').hidden; }

/* ------------------------------------------------------------------ commands */
const cmd = (type, extra = {}) => api.invoke('cmd', { type, ...extra });
function go(i) { cmd('go', { index: i }); }
function setTool(t) {
  tool = t;
  $('#laserBtn').classList.toggle('on', t === 'laser');
  $('#penBtn').classList.toggle('on', t === 'pen');
  $('#swatches').hidden = t !== 'pen';
  $('#curShield').className = 'shield' + (t ? ' ' + t : '');
  if (t !== 'laser') api.send('overlay', { type: 'laser', on: false });
}
function toggleAuto(force) {
  const on = force !== undefined ? force : !autoScroll;
  clearInterval(autoScroll); autoScroll = null;
  if (on) autoScroll = setInterval(() => { $('#notes').scrollTop += autoSpeed * 0.5; }, 30);
  $('#autoBtn').classList.toggle('on', !!autoScroll);
}
function toast(msg, ms = 2600) {
  const t = $('#toast'); t.textContent = msg; t.hidden = false;
  clearTimeout(t._h); t._h = setTimeout(() => t.hidden = true, ms);
}
async function endShow() {
  if (recState === 'recording' || recState === 'paused') {
    if (!confirm('Stop recording and save the video before ending the show?')) return;
    await stopRecording();
  }
  cmd('end');
}

function handleKey(k) {
  const key = k.key;
  if (!$('#doneOv').hidden) { if (key === 'Escape' || key === 'Enter') $('#doneOv').hidden = true; return; }
  if (recState === 'countdown' || recState === 'preparing' || recState === 'saving') { if (key === 'Escape' && recState === 'countdown') cancelCountdown = true; return; }
  if (key === '__click') return cmd('next');
  if (!$('#navOv').hidden || !$('#helpOv').hidden) {
    if (key === 'Escape' || key === 'g' || key === 'G' || key === '?') return closeOverlays();
    if (!/^[0-9]$/.test(key) && key !== 'Enter' && key !== 'Backspace') return;
  }
  if (/^[0-9]$/.test(key)) { typed = (typed + key).slice(0, 4); $('#jump').textContent = 'Go to ' + typed; $('#jump').hidden = false; return; }
  if (typed) {
    if (key === 'Enter') { go(Math.max(0, +typed - 1)); }
    if (key === 'Backspace') { typed = typed.slice(0, -1); $('#jump').textContent = 'Go to ' + typed; $('#jump').hidden = !typed; return; }
    typed = ''; $('#jump').hidden = true; closeOverlays();
    if (key === 'Enter' || key === 'Escape') return;
  }
  if (k.shift && (key === 'R' || key === 'r')) { if (mode === 'record') toggleRecord(); return; }
  if (k.shift && (key === 'P' || key === 'p')) { if (mode === 'record') togglePause(); return; }
  if (k.meta || k.alt) return;
  switch (key) {
    case 'ArrowRight': case ' ': case 'Enter': case 'PageDown': case 'n': case 'N': cmd('next'); break;
    case 'ArrowLeft': case 'PageUp': case 'Backspace': case 'p': case 'P': cmd('prev'); break;
    case 'Home': go(0); break;
    case 'End': go(Math.max(0, st.count - 1)); break;
    case 'b': case 'B': cmd('blank', { color: '#000' }); break;
    case 'w': case 'W': cmd('blank', { color: '#fff' }); break;
    case 'l': case 'L': setTool(tool === 'laser' ? null : 'laser'); break;
    case 'i': case 'I': setTool(tool === 'pen' ? null : 'pen'); break;
    case 'e': case 'E': api.send('overlay', { type: 'clear' }); break;
    case 'g': case 'G': $('#navOv').hidden = false; renderNav(); break;
    case '?': case '/': $('#helpOv').hidden = false; break;
    case 'a': case 'A': toggleAuto(); break;
    case '[': autoSpeed = Math.max(1, autoSpeed - 1); toast('Scroll speed ' + autoSpeed); break;
    case ']': autoSpeed = Math.min(10, autoSpeed + 1); toast('Scroll speed ' + autoSpeed); break;
    case '+': case '=': setFont(fontSize + 2); saveFont(); break;
    case '-': case '_': setFont(fontSize - 2); saveFont(); break;
    case 'ArrowDown': $('#notes').scrollBy({ top: fontSize * 3, behavior: 'smooth' }); break;
    case 'ArrowUp': $('#notes').scrollBy({ top: -fontSize * 3, behavior: 'smooth' }); break;
    case 'r': case 'R': resetTimer(); break;
    case 'x': case 'X': cmd('swap'); break;
    case 'Escape': if (tool) setTool(null); else endShow(); break;
  }
}
let fontTimer;
function saveFont() { clearTimeout(fontTimer); fontTimer = setTimeout(() => api.invoke('settings:set', { notesSize: fontSize }), 500); }

document.addEventListener('keydown', e => {
  if (editing && e.target === $('#nedit')) { if (e.key === 'Escape') cancelEdit(); if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') saveEdit(); return; }
  if (e.target.matches && e.target.matches('input,select,textarea')) return;
  if ((e.metaKey || e.ctrlKey) && !e.shiftKey) return; // let menu shortcuts through
  e.preventDefault();
  handleKey({ key: e.key, shift: e.shiftKey, meta: e.metaKey || e.ctrlKey, alt: e.altKey });
});

/* ------------------------------------------------------------------ laser & pen on the current slide */
const shield = $('#curShield');
function norm(e) {
  const r = shield.getBoundingClientRect();
  const ar = st.contentAspect;
  let bx = 0, by = 0, bw = r.width, bh = r.height;
  if (ar) { bw = r.width; bh = r.width / ar; if (bh > r.height) { bh = r.height; bw = r.height * ar; } bx = (r.width - bw) / 2; by = (r.height - bh) / 2; }
  const x = (e.clientX - r.left - bx) / bw, y = (e.clientY - r.top - by) / bh;
  return { x, y, inside: x >= 0 && x <= 1 && y >= 0 && y <= 1 };
}
let laserRaf = 0, laserPt = null;
shield.addEventListener('pointermove', e => {
  if (tool === 'laser') {
    laserPt = norm(e);
    if (!laserRaf) laserRaf = requestAnimationFrame(() => { laserRaf = 0; api.send('overlay', { type: 'laser', x: laserPt.x, y: laserPt.y, on: laserPt.inside }); });
  } else if (tool === 'pen' && drawing) {
    const p = norm(e); api.send('overlay', { type: 'stroke-pt', x: p.x, y: p.y });
  }
});
shield.addEventListener('pointerleave', () => { if (tool === 'laser') api.send('overlay', { type: 'laser', on: false }); });
shield.addEventListener('pointerdown', e => {
  if (tool !== 'pen') return;
  drawing = true; shield.setPointerCapture(e.pointerId);
  const p = norm(e); api.send('overlay', { type: 'stroke-start', x: p.x, y: p.y, color: penColor });
});
shield.addEventListener('pointerup', () => { drawing = false; });
const COLORS = ['#ff3b30', '#ffd60a', '#ffffff', '#30d158', '#0a84ff'];
$('#swatches').innerHTML = COLORS.map(c => `<button data-c="${c}" style="background:${c}" class="${c === penColor ? 'on' : ''}" aria-label="Pen color"></button>`).join('');
$('#swatches').onclick = e => { const b = e.target.closest('[data-c]'); if (!b) return; penColor = b.dataset.c; [...$('#swatches').children].forEach(x => x.classList.toggle('on', x === b)); };

/* ------------------------------------------------------------------ timer & clock */
function resetTimer() { showStart = Date.now(); toast('Timer reset'); }
function tickClock() {
  const now = new Date();
  $('#clock').textContent = now.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  const recording = recState === 'recording' || recState === 'paused';
  const elapsed = recording && recInfo ? recInfo.elapsed : Date.now() - showStart;
  const limit = (settings.countdownMin || 0) * 60000;
  const t = $('#timer');
  if (settings.timerMode === 'countdown' && limit) {
    const left = limit - elapsed;
    t.innerHTML = (left < 0 ? '+' : '') + mmss(left) + '<small>left</small>';
    t.classList.toggle('over', left < 0); t.classList.toggle('warn', left >= 0 && left < 30000);
  } else {
    t.innerHTML = mmss(elapsed) + (limit ? `<small>of ${mmss(limit)}</small>` : '');
    t.classList.toggle('over', !!limit && elapsed > limit); t.classList.toggle('warn', !!limit && elapsed <= limit && limit - elapsed < 30000);
  }
  if (recording && recInfo) $('#recTime').textContent = mmss(recInfo.elapsed + (recState === 'recording' ? Date.now() - recInfo.at : 0));
}
$('#timer').onclick = () => api.invoke('settings:set', { timerMode: settings.timerMode === 'countdown' ? 'elapsed' : 'countdown' });
setInterval(tickClock, 250);

/* ------------------------------------------------------------------ script editing */
function startEdit() {
  const n = st.notes[st.index];
  editing = true;
  $('#nedit').value = n ? (n.kind === 'text' ? n.v : htmlToText(n.v)) : '';
  $('#notes').hidden = true; $('#nedit').hidden = false; $('#editbar').hidden = false;
  $('#nReset').style.display = n && n.edited ? '' : 'none';
  $('#nedit').focus();
}
function endEdit() { editing = false; $('#notes').hidden = false; $('#nedit').hidden = true; $('#editbar').hidden = true; lastNoteKey = ''; render(); }
function cancelEdit() { endEdit(); }
async function saveEdit() { await api.invoke('notes:save', { index: st.index, text: $('#nedit').value }); endEdit(); toast('Script saved next to the HTML file'); }
$('#editBtn').onclick = () => editing ? cancelEdit() : startEdit();
$('#nCancel').onclick = cancelEdit;
$('#nSave').onclick = saveEdit;
$('#nReset').onclick = async () => { await api.invoke('notes:save', { index: st.index, text: null }); endEdit(); };
$('#fMinus').onclick = () => { setFont(fontSize - 2); saveFont(); };
$('#fPlus').onclick = () => { setFont(fontSize + 2); saveFont(); };
$('#autoBtn').onclick = () => toggleAuto();

/* ------------------------------------------------------------------ recording */
function renderRecCtl() {
  const box = $('#recCtl');
  if (mode !== 'record') { box.innerHTML = ''; return; }
  const sig = recState;
  if (box.dataset.sig === sig) return;
  box.dataset.sig = sig;
  if (recState === 'idle') box.innerHTML = `<button class="btn rec" id="recStart" title="Start recording (⇧R)"><span class="dot"></span>Start Recording</button>`;
  else if (recState === 'recording' || recState === 'paused') box.innerHTML =
    `<button class="btn" id="recPause" title="Pause / resume (⇧P)">${recState === 'paused' ? 'Resume' : 'Pause'}</button>
     <button class="btn rec" id="recStop" title="Stop and save (⇧R)"><svg width="12" height="12" viewBox="0 0 12 12"><rect width="12" height="12" rx="2" fill="currentColor"/></svg>Stop &amp; Save</button>`;
  else box.innerHTML = `<button class="btn" disabled>${recState === 'saving' ? 'Saving…' : 'Preparing…'}</button>`;
  const s = $('#recStart'), p = $('#recPause'), x = $('#recStop');
  if (s) s.onclick = () => toggleRecord();
  if (p) p.onclick = () => togglePause();
  if (x) x.onclick = () => toggleRecord();
}
function setRecState(s) {
  recState = s;
  $('#recbox').hidden = !(s === 'recording' || s === 'paused');
  $('#recbox').classList.toggle('paused', s === 'paused');
  renderRecCtl();
}
async function toggleRecord() {
  if (recState === 'idle') return startRecording();
  if (recState === 'recording' || recState === 'paused') return stopRecording();
}

async function openMic() {
  const id = settings.micId;
  if (id === 'none') return null;
  await api.invoke('mic:access');
  const want = { echoCancellation: false, noiseSuppression: true, autoGainControl: true, channelCount: 1, sampleRate: 48000 };
  try {
    return await navigator.mediaDevices.getUserMedia({ audio: id && id !== 'default' ? { ...want, deviceId: { exact: id } } : want });
  } catch (e) {
    try { return await navigator.mediaDevices.getUserMedia({ audio: true }); } catch (e2) { return null; }
  }
}
function startMeter(stream) {
  try {
    audioCtx = new AudioContext();
    const an = audioCtx.createAnalyser(); an.fftSize = 1024;
    audioCtx.createMediaStreamSource(stream).connect(an);
    const buf = new Float32Array(an.fftSize);
    const loop = () => {
      an.getFloatTimeDomainData(buf);
      let sum = 0; for (const v of buf) sum += v * v;
      const db = 20 * Math.log10(Math.sqrt(sum / buf.length) + 1e-6);
      $('#meter').style.width = Math.max(0, Math.min(100, (db + 60) / 60 * 100)) + '%';
      meterRaf = requestAnimationFrame(loop);
    };
    loop();
  } catch (e) {}
}
function stopMic() {
  cancelAnimationFrame(meterRaf);
  if (audioCtx) { audioCtx.close().catch(() => {}); audioCtx = null; }
  if (mic) { mic.getTracks().forEach(t => t.stop()); mic = null; }
  $('#meter').style.width = '0';
}

let cancelCountdown = false;
async function countdown(n) {
  cancelCountdown = false;
  $('#countOv').hidden = false;
  for (let i = n; i > 0; i--) {
    $('#countNum').innerHTML = i + '<small>Recording starts · Esc to cancel</small>';
    await sleep(1000);
    if (cancelCountdown) break;
  }
  $('#countOv').hidden = true;
  return !cancelCountdown;
}

async function startRecording() {
  if (recState !== 'idle') return;
  setRecState('preparing');
  try {
    mic = await openMic();
    if (!mic && settings.micId !== 'none') toast('No microphone available — recording video without narration', 4000);
    const prep = api.invoke('rec:prepare');
    setRecState('countdown');
    const [ok] = await Promise.all([countdown(3), prep]);
    if (!ok) { await api.invoke('rec:cancel'); stopMic(); setRecState('idle'); return; }
    const t0 = await api.invoke('rec:start');
    recInfo = { elapsed: 0, at: Date.now() };
    if (mic) {
      startMeter(mic);
      const type = MediaRecorder.isTypeSupported('audio/webm;codecs=opus') ? 'audio/webm;codecs=opus' : 'audio/webm';
      mr = new MediaRecorder(mic, { mimeType: type, audioBitsPerSecond: 192000 });
      mr.ondataavailable = e => { if (!e.data || !e.data.size) return; const blob = e.data; chain = chain.then(async () => api.send('rec:audio', new Uint8Array(await blob.arrayBuffer()))); };
      mr.onstart = () => api.invoke('rec:audioStarted', Date.now());
      mr.start(1000);
    }
    showStart = t0;
    setRecState('recording');
  } catch (e) {
    stopMic(); setRecState('idle');
    await api.invoke('rec:cancel').catch(() => {});
    $('#countOv').hidden = true;
    showDone({ error: e.message || String(e) });
  }
}
async function togglePause() {
  if (recState === 'recording') { if (mr && mr.state === 'recording') mr.pause(); await api.invoke('rec:pause'); setRecState('paused'); }
  else if (recState === 'paused') { if (mr && mr.state === 'paused') mr.resume(); await api.invoke('rec:resume'); setRecState('recording'); }
}
async function stopRecording() {
  if (recState !== 'recording' && recState !== 'paused') return;
  setRecState('saving');
  $('#saveOv').hidden = false; $('#saveMsg').textContent = 'Saving video…';
  try {
    if (mr && mr.state !== 'inactive') { await new Promise(r => { mr.onstop = r; mr.stop(); }); }
    await chain; mr = null;
    stopMic();
    const res = await api.invoke('rec:stop');
    $('#saveOv').hidden = true; setRecState('idle');
    showDone(res);
    return res;
  } catch (e) {
    $('#saveOv').hidden = true; setRecState('idle'); stopMic();
    showDone({ error: (e.message || String(e)).replace(/^Error invoking remote method '[^']+': (Error: )?/, '') });
  }
}
function showDone(res) {
  const ov = $('#doneOv');
  if (res.error) {
    $('#doneTitle').textContent = 'Recording failed';
    $('#doneInfo').textContent = res.error;
    $('#doneRow').innerHTML = `<button class="btn primary" id="dOk">OK</button>`;
  } else {
    $('#doneTitle').textContent = 'Recording saved';
    $('#doneInfo').innerHTML = `${esc(res.file)}<br><span style="color:var(--faint)">${res.width}×${res.height} · ${res.fps} fps · ${mmss(res.duration * 1000)} · ${res.audio ? 'with narration' : 'no narration'}</span>`;
    $('#doneRow').innerHTML = `<button class="btn" id="dShow">${isMac ? 'Show in Finder' : 'Show in folder'}</button><button class="btn" id="dPlay">Play video</button><button class="btn primary" id="dOk">Done</button>`;
    $('#dShow').onclick = () => api.invoke('reveal', res.file);
    $('#dPlay').onclick = () => api.invoke('openPath', res.file);
  }
  $('#dOk').onclick = () => ov.hidden = true;
  ov.hidden = false;
}
api.on('rec', s => { if (s.state === 'recording' || s.state === 'paused') recInfo = { elapsed: s.elapsed, at: Date.now() }; });

/* ------------------------------------------------------------------ buttons */
$('#prevBtn').onclick = () => cmd('prev');
$('#nextBtn').onclick = () => cmd('next');
$('#laserBtn').onclick = () => setTool(tool === 'laser' ? null : 'laser');
$('#penBtn').onclick = () => setTool(tool === 'pen' ? null : 'pen');
$('#eraseBtn').onclick = () => api.send('overlay', { type: 'clear' });
$('#blackBtn').onclick = () => cmd('blank', { color: '#000' });
$('#whiteBtn').onclick = () => cmd('blank', { color: '#fff' });
$('#navBtn').onclick = () => { $('#navOv').hidden = false; renderNav(); };
$('#swapBtn').onclick = () => cmd('swap');
$('#helpBtn').onclick = () => { $('#helpOv').hidden = false; };
$('#endBtn').onclick = () => endShow();
$('#navGrid').onclick = e => { const b = e.target.closest('[data-i]'); if (b) { go(+b.dataset.i); closeOverlays(); } };
['#navOv', '#helpOv'].forEach(s => $(s).addEventListener('click', e => { if (e.target === $(s)) closeOverlays(); }));

/* ------------------------------------------------------------------ boot */
api.on('state', s => { st = s; settings = s.settings; render(); });
api.on('key', k => handleKey(k));
(async () => {
  st = await api.invoke('state');
  mode = st.mode; settings = st.settings;
  setFont(settings.notesSize || 30);
  setRecState('idle');
  render();
  if (st.test) runTest();
})();

async function runTest() {
  await sleep(4000);
  api.send('test:shot', 'presenter-idle');
  if (mode !== 'record') { await sleep(500); api.send('test:done', { ok: true }); return; }
  startRecording();
  while (recState !== 'recording') { await sleep(100); if (recState === 'idle') break; }
  await sleep(2000); cmd('next');
  await sleep(1500); setTool('laser'); api.send('overlay', { type: 'laser', x: 0.5, y: 0.5, on: true });
  await sleep(1500); api.send('test:shot', 'presenter-rec');
  cmd('go', { index: 3 });
  await sleep(3500);
  const res = await stopRecording();
  api.send('test:done', res || { error: 'no result' });
}
