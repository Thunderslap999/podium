'use strict';
/*
 * Deck adapter. Runs inside every view that shows the HTML deck
 * (audience screen, presenter previews, recorder, home preview).
 *
 * - Detects how the deck works (reveal.js, class-based slides, scroll-based, or unknown)
 * - Reports slide index / count / titles / notes to the main process
 * - Executes navigation commands so every view stays in sync
 * - Blocks direct user input (so views can't drift apart) and forwards it to the app
 * - Draws the laser pointer, pen ink and black/white screens on top of the deck
 */
const { ipcRenderer, webFrame } = require('electron');

let cfg = null;
let mode = 'unknown';        // 'reveal' | 'class' | 'scroll' | 'keys'
let slides = [];
let keyIndex = 0;            // index tracked by key presses for 'keys' mode
let lastSig = '';
let lastIndex = -1;
let deckScript = null;

// world 0 = the page's own JS world (so we can see window.Reveal, window.deckScript, page key handlers)
const mainWorld = (code) => webFrame.executeJavaScriptInIsolatedWorld(0, [{ code }]).catch(() => null);

/* ---------- key dispatch in the page's own JS world ---------- */
const KEYCODES = { ArrowRight: 39, ArrowLeft: 37, Home: 36, End: 35 };
function pressKey(key) {
  const kc = KEYCODES[key] || 0;
  return mainWorld(`(function(){
    var t = (document.activeElement && document.activeElement !== document.documentElement) ? document.activeElement : (document.body || document.documentElement);
    ['keydown','keyup'].forEach(function(type){
      var ev = new KeyboardEvent(type, {key:${JSON.stringify(key)}, code:${JSON.stringify(key)}, keyCode:${kc}, which:${kc}, bubbles:true, cancelable:true, composed:true});
      try { Object.defineProperty(ev, 'keyCode', {get:function(){return ${kc}}}); Object.defineProperty(ev, 'which', {get:function(){return ${kc}}}); } catch(e) {}
      t.dispatchEvent(ev);
    });
    return true;
  })()`);
}

/* ---------- slide detection ---------- */
const STRONG = /(^|\s)(active|present|current|is-active|is-current|slide--active)(\s|$)/;
const WEAK = /(^|\s)(visible|show|shown|on)(\s|$)/;

function findSlides() {
  const sels = ['.slide', '.reveal .slides > section', 'section.slide', '[data-slide]', 'body > section', 'main > section', '.slides > *'];
  for (const s of sels) {
    const n = [...document.querySelectorAll(s)].filter(el => !el.closest('#__podium_ov'));
    if (n.length >= 2) return n;
  }
  return [];
}
const cls = (el) => (typeof el.className === 'string' ? el.className : (el.className && el.className.baseVal) || '');

function classIndex() {
  let i = slides.findIndex(el => STRONG.test(cls(el)) || el.getAttribute('aria-current') === 'true' || el.getAttribute('aria-current') === 'step');
  if (i >= 0) return i;
  const weak = slides.filter(el => WEAK.test(cls(el)));
  if (weak.length === 1) return slides.indexOf(weak[0]);
  return -1;
}
function scrollIndex() {
  const cx = innerWidth / 2, cy = innerHeight / 2;
  let best = 0, bestD = Infinity;
  slides.forEach((el, i) => {
    const r = el.getBoundingClientRect();
    if (r.left <= cx && r.right >= cx && r.top <= cy && r.bottom >= cy) { best = i; bestD = -1; }
    else if (bestD >= 0) {
      const d = Math.abs((r.top + r.bottom) / 2 - cy) + Math.abs((r.left + r.right) / 2 - cx);
      if (d < bestD) { bestD = d; best = i; }
    }
  });
  return best;
}
function currentIndex() {
  if (mode === 'class') { const i = classIndex(); return i < 0 ? 0 : i; }
  if (mode === 'scroll') return scrollIndex();
  if (mode === 'keys') return keyIndex;
  return 0;
}
function titleOf(el, i) {
  const h = el.querySelector('h1,h2,h3,.title');
  const t = h ? h.textContent.replace(/\s+/g, ' ').trim() : '';
  return t ? t.slice(0, 90) : 'Slide ' + (i + 1);
}
function noteOf(el, i) {
  if (deckScript && deckScript[i] != null) return String(deckScript[i]);
  const a = el.querySelector('aside.notes, .notes[hidden], [data-notes-content]');
  if (a) return a.innerHTML;
  const d = el.getAttribute('data-notes');
  if (d) return '<p>' + d.replace(/&/g, '&amp;').replace(/</g, '&lt;') + '</p>';
  return '';
}

async function detect() {
  // reveal.js exposes a global API
  for (let tries = 0; tries < 8; tries++) {
    const hasReveal = await mainWorld('!!(window.Reveal && Reveal.getSlides && Reveal.isReady && Reveal.isReady())');
    if (hasReveal) { mode = 'reveal'; break; }
    slides = findSlides();
    if (slides.length >= 2) {
      mode = slides.some(el => STRONG.test(cls(el)) || WEAK.test(cls(el))) ? 'class' : 'scroll';
      if (mode === 'class' || tries >= 3) break;
    }
    await new Promise(r => setTimeout(r, 200));
  }
  if (mode === 'unknown') mode = 'keys';
  const ds = await mainWorld('Array.isArray(window.deckScript) ? JSON.stringify(window.deckScript) : null');
  try { deckScript = ds ? JSON.parse(ds) : null; } catch (e) { deckScript = null; }
}

async function collect(force) {
  let st;
  if (mode === 'reveal') {
    st = await mainWorld(`(function(){
      var s = Reveal.getSlides(), c = Reveal.getCurrentSlide();
      return { index: Math.max(0, s.indexOf(c)), count: s.length,
        titles: s.map(function(e,i){ var h=e.querySelector('h1,h2,h3'); var t=h?h.textContent.replace(/\\s+/g,' ').trim():''; return t?t.slice(0,90):('Slide '+(i+1)); }),
        notes: s.map(function(e){ var a=e.querySelector('aside.notes'); return a?a.innerHTML:(e.getAttribute('data-notes')||''); }) };
    })()`);
    if (!st) return;
  } else {
    if (mode === 'class' || mode === 'scroll') { const fresh = findSlides(); if (fresh.length >= 2) slides = fresh; }
    st = {
      index: currentIndex(),
      count: mode === 'keys' ? 0 : slides.length,
      titles: slides.map(titleOf),
      notes: slides.map(noteOf)
    };
  }
  st.mode = mode; st.vw = innerWidth; st.vh = innerHeight; st.dpr = devicePixelRatio;
  st.title = document.title || '';
  const sig = st.index + '/' + st.count + '/' + st.titles.join('|').length;
  if (st.index !== lastIndex) { clearInk(); lastIndex = st.index; }
  if (force || sig !== lastSig) { lastSig = sig; ipcRenderer.send('deck:state', st); }
}

/* ---------- navigation ---------- */
async function step(dir) {
  if (mode === 'reveal') { await mainWorld(dir > 0 ? 'Reveal.next()' : 'Reveal.prev()'); }
  else if (mode === 'scroll') { const i = Math.max(0, Math.min(slides.length - 1, scrollIndex() + dir)); slides[i].scrollIntoView({ block: 'start', behavior: 'instant' }); }
  else { await pressKey(dir > 0 ? 'ArrowRight' : 'ArrowLeft'); if (mode === 'keys') keyIndex = Math.max(0, keyIndex + dir); }
  collect();
}
async function goTo(n) {
  if (mode === 'reveal') {
    await mainWorld(`(function(){var s=Reveal.getSlides()[${n | 0}]; if(s){var x=Reveal.getIndices(s); Reveal.slide(x.h, x.v||0);} })()`);
  } else if (mode === 'scroll') {
    if (slides[n]) slides[n].scrollIntoView({ block: 'start', behavior: 'instant' });
  } else if (mode === 'class') {
    for (let guard = 0; guard < 300; guard++) {
      const i = classIndex();
      if (i === n) break;
      if (i < 0) { await pressKey('Home'); continue; }
      await pressKey(i < n ? 'ArrowRight' : 'ArrowLeft');
      if (classIndex() === i) { // key didn't change slide (builds/fragments) - keep stepping, but stop if truly stuck
        let moved = false;
        for (let k = 0; k < 12 && !moved; k++) { await pressKey(i < n ? 'ArrowRight' : 'ArrowLeft'); moved = classIndex() !== i; }
        if (!moved) break;
      }
    }
  } else {
    while (keyIndex < n) { await pressKey('ArrowRight'); keyIndex++; }
    while (keyIndex > n) { await pressKey('ArrowLeft'); keyIndex--; }
  }
  collect(true);
}
async function replay() {
  // re-enter the current slide so its entrance animations play again
  if (mode === 'reveal') { await mainWorld('(function(){var x=Reveal.getIndices(); Reveal.slide(x.h,x.v,x.f);})()'); return; }
  if (mode !== 'class') return;
  const i = classIndex();
  if (i > 0) { await pressKey('ArrowLeft'); await pressKey('ArrowRight'); }
  else if (slides.length > 1) { await pressKey('ArrowRight'); await pressKey('ArrowLeft'); }
  collect(true);
}

ipcRenderer.on('deck:cmd', (e, c) => {
  if (!c) return;
  if (c.type === 'next') step(1);
  else if (c.type === 'prev') step(-1);
  else if (c.type === 'go') goTo(c.index | 0);
  else if (c.type === 'replay') replay();
  else if (c.type === 'report') collect(true);
});

/* ---------- input lock (views must only move when the app says so) ---------- */
const BLOCK = ['keydown', 'keyup', 'keypress', 'mousedown', 'mouseup', 'click', 'dblclick', 'auxclick', 'contextmenu', 'wheel', 'pointerdown', 'pointerup', 'touchstart', 'touchend', 'touchmove'];
BLOCK.forEach(type => window.addEventListener(type, (e) => {
  if (!cfg || !cfg.lockInput || !e.isTrusted) return;
  e.stopImmediatePropagation();
  if (e.cancelable) e.preventDefault();
  if (!cfg.forwardInput) return;
  if (type === 'keydown') ipcRenderer.send('deck:userkey', { key: e.key, shift: e.shiftKey, meta: e.metaKey || e.ctrlKey, alt: e.altKey });
  else if (type === 'click' && e.button === 0) ipcRenderer.send('deck:userkey', { key: '__click' });
}, { capture: true, passive: false }));

/* ---------- overlay: laser, ink, blank screen, cursor ---------- */
let ov, cv, ctx, laser, blank, style;
let strokes = [];
let cursorTimer = null;

function contentBox() {
  const W = innerWidth, H = innerHeight, ar = cfg && cfg.aspect;
  if (!ar) return { x: 0, y: 0, w: W, h: H };
  let w = W, h = W / ar;
  if (h > H) { h = H; w = H * ar; }
  return { x: (W - w) / 2, y: (H - h) / 2, w, h };
}
function ensureOverlay() {
  if (ov || !document.documentElement) return;
  ov = document.createElement('div');
  ov.id = '__podium_ov';
  ov.style.cssText = 'position:fixed;inset:0;z-index:2147483647;pointer-events:none;contain:strict;';
  cv = document.createElement('canvas');
  cv.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;';
  laser = document.createElement('div');
  laser.style.cssText = 'position:absolute;left:0;top:0;width:22px;height:22px;margin:-11px 0 0 -11px;border-radius:50%;background:radial-gradient(circle,#fff 0 18%,#ff3b30 34%,rgba(255,59,48,.55) 60%,rgba(255,59,48,0) 72%);box-shadow:0 0 18px 6px rgba(255,59,48,.55);opacity:0;transition:opacity .12s;will-change:transform;';
  blank = document.createElement('div');
  blank.style.cssText = 'position:absolute;inset:0;opacity:0;transition:opacity .25s;';
  ov.append(blank, cv, laser);
  document.documentElement.appendChild(ov);
  ctx = cv.getContext('2d');
  addEventListener('resize', drawInk);
  drawInk();
}
function drawInk() {
  if (!cv) return;
  const dpr = devicePixelRatio || 1;
  cv.width = Math.round(innerWidth * dpr); cv.height = Math.round(innerHeight * dpr);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, innerWidth, innerHeight);
  const b = contentBox();
  ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  for (const s of strokes) {
    if (!s.pts.length) continue;
    ctx.strokeStyle = s.color; ctx.lineWidth = Math.max(2, b.w * 0.0045);
    ctx.beginPath();
    s.pts.forEach(([x, y], i) => { const px = b.x + x * b.w, py = b.y + y * b.h; i ? ctx.lineTo(px, py) : ctx.moveTo(px, py); });
    if (s.pts.length === 1) ctx.lineTo(b.x + s.pts[0][0] * b.w + 0.1, b.y + s.pts[0][1] * b.h);
    ctx.stroke();
  }
}
function clearInk() { strokes = []; drawInk(); }

ipcRenderer.on('deck:overlay', (e, o) => {
  ensureOverlay();
  if (!ov) return;
  if (o.type === 'laser') {
    const b = contentBox();
    laser.style.opacity = o.on ? '1' : '0';
    if (o.on) laser.style.transform = `translate(${b.x + o.x * b.w}px, ${b.y + o.y * b.h}px)`;
  } else if (o.type === 'stroke-start') { strokes.push({ color: o.color || '#ff3b30', pts: [[o.x, o.y]] }); drawInk(); }
  else if (o.type === 'stroke-pt') { const s = strokes[strokes.length - 1]; if (s) { s.pts.push([o.x, o.y]); drawInk(); } }
  else if (o.type === 'clear') clearInk();
  else if (o.type === 'blank') { blank.style.background = o.color || 'transparent'; blank.style.opacity = o.color ? '1' : '0'; }
});

function applyConfig() {
  if (!document.head && !document.documentElement) return;
  if (!style) { style = document.createElement('style'); style.id = '__podium_style'; (document.head || document.documentElement).appendChild(style); }
  style.textContent =
    (cfg.hide ? cfg.hide + '{display:none!important}\n' : '') +
    'html.__podium_nocursor, html.__podium_nocursor *{cursor:none!important}\n' +
    (cfg.role !== 'audience' ? 'html{overflow:hidden!important}\n' : '');
  ensureOverlay();
  drawInk();
  if (cfg.cursorHide) {
    const hide = () => document.documentElement.classList.add('__podium_nocursor');
    hide();
    addEventListener('mousemove', () => {
      document.documentElement.classList.remove('__podium_nocursor');
      clearTimeout(cursorTimer); cursorTimer = setTimeout(hide, 1500);
    }, { passive: true });
  }
}

let started = false;
ipcRenderer.on('deck:config', async (e, c) => {
  const firstTime = !cfg;
  cfg = c;
  applyConfig();
  if (firstTime && !started) {
    started = true;
    await detect();
    await collect(true);
    if (mode === 'class' || mode === 'scroll') {
      new MutationObserver(() => collect()).observe(document.body || document.documentElement, { attributes: true, subtree: true, attributeFilter: ['class', 'aria-current', 'hidden', 'style'] });
    }
    addEventListener('scroll', () => collect(), { passive: true, capture: true });
    addEventListener('hashchange', () => collect());
    setInterval(() => collect(), 400);
  }
});

/* say hello until the app has configured us */
function hello() {
  if (cfg) return;
  ipcRenderer.send('deck:hello');
  setTimeout(hello, 300);
}
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', hello);
else hello();
