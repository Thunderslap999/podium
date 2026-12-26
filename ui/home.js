'use strict';
const api = window.podium;
const $ = s => document.querySelector(s);
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const base = p => p.split(/[\\/]/).pop();
let st = null, wv = null, wvUrl = '';

function render() {
  if (!st) return;
  const s = st.settings;
  // recent
  const rec = s.recent || [];
  $('#recent').innerHTML = rec.length
    ? rec.map(p => `<li data-p="${esc(p)}" class="${st.deck && st.deck.path === p ? 'on' : ''}" title="${esc(p)}"><span>${esc(base(p).replace(/\.html?$/i, ''))}</span><button class="x" data-x="${esc(p)}" aria-label="Remove from recent">✕</button></li>`).join('')
    : '<li class="none">No recent presentations</li>';

  $('#empty').hidden = !!st.deck;
  $('#deck').hidden = !st.deck;
  if (!st.deck) return;

  $('#dtitle').textContent = st.title || st.deck.name;
  $('#dpath').textContent = st.deck.path;
  $('#pvBox').parentElement.style.setProperty('--ar', st.contentAspect || 16 / 9);

  if (wvUrl !== st.deck.url) {
    wvUrl = st.deck.url;
    if (wv) wv.remove();
    wv = document.createElement('webview');
    wv.setAttribute('partition', 'deck');
    wv.setAttribute('src', st.deck.url);
    wv.addEventListener('dom-ready', () => api.invoke('webview:register', { role: 'home-preview', id: wv.getWebContentsId() }));
    $('#pvBox').prepend(wv);
  }

  const withNotes = st.notes.filter(n => n.v && n.v.trim()).length;
  const modeLabel = { class: 'Slide deck', reveal: 'reveal.js', scroll: 'Scrolling page', keys: 'Keyboard-driven page' }[st.deckMode] || 'Loading…';
  $('#meta').innerHTML = `
    <span class="tag"><b>${st.count || '–'}</b> slides</span>
    <span class="tag"><span class="${withNotes ? 'ok' : 'no'}"></span>${withNotes ? `Script on <b>${withNotes}</b> slides` : 'No script found'}</span>
    <span class="tag">${modeLabel}</span>
    <span class="tag">Starts at slide <b>${st.index + 1}</b></span>`;

  const list = st.titles.length ? st.titles : [];
  $('#slist').innerHTML = list.map((t, i) => `<li data-i="${i}" class="${i === st.index ? 'on' : ''}"><span class="n">${i + 1}</span><span>${esc(t)}</span>${st.notes[i] && st.notes[i].v ? '<span class="note">script</span>' : ''}</li>`).join('')
    || '<li style="cursor:default">Slides will appear here once the deck loads.</li>';
}

function fillSettings() {
  const s = st.settings;
  $('#s-presOne').checked = !!s.presenterOnSingle;
  $('#s-count').value = s.countdownMin;
  $('#s-auto').value = s.autoAdvance;
  $('#s-loop').checked = !!s.loop;
  $('#s-res').value = String(s.resolution);
  $('#s-fps').value = String(s.fps);
  $('#s-aspect').value = s.aspect;
  $('#s-hide').checked = !!s.hideDeckControls;
  $('#s-sel').value = s.hideSelectors;
  const dir = st.saveDir;
  $('#s-dir').textContent = base(dir) || dir;
  $('#s-dir').title = dir;
}

async function fillDisplays() {
  const ds = await api.invoke('displays');
  const cur = st.settings.audienceDisplay;
  $('#s-display').innerHTML = `<option value="auto">Automatic (external if connected)</option>` +
    ds.map(d => `<option value="${d.id}">${esc(d.label)} — ${d.size}${d.primary ? ' (main)' : ''}</option>`).join('');
  $('#s-display').value = ds.some(d => d.id === String(cur)) ? String(cur) : 'auto';
}

async function fillMics(ask) {
  if (ask) { try { const s = await navigator.mediaDevices.getUserMedia({ audio: true }); s.getTracks().forEach(t => t.stop()); } catch (e) {} }
  let devs = [];
  try { devs = (await navigator.mediaDevices.enumerateDevices()).filter(d => d.kind === 'audioinput'); } catch (e) {}
  const named = devs.some(d => d.label);
  const cur = st.settings.micId;
  $('#s-mic').innerHTML = `<option value="default">System default</option>` +
    devs.filter(d => d.deviceId !== 'default' && d.deviceId !== 'communications').map(d => `<option value="${esc(d.deviceId)}">${esc(d.label || 'Microphone')}</option>`).join('') +
    `<option value="none">No narration (video only)</option>` + (named ? '' : `<option value="__ask">Show microphone names…</option>`);
  $('#s-mic').value = [...$('#s-mic').options].some(o => o.value === cur) ? cur : 'default';
}

const set = patch => api.invoke('settings:set', patch);

function bind() {
  $('#openBtn').onclick = $('#openBtn2').onclick = () => api.invoke('open');
  $('#playBtn').onclick = () => api.invoke('show:start', 'play');
  $('#rehearseBtn').onclick = () => api.invoke('show:start', 'rehearse');
  $('#recordBtn').onclick = () => api.invoke('show:start', 'record');
  $('#dpath').onclick = () => st.deck && api.invoke('reveal', st.deck.path);
  $('#recent').onclick = e => {
    const x = e.target.closest('[data-x]');
    if (x) { e.stopPropagation(); api.invoke('recent:remove', x.dataset.x); return; }
    const li = e.target.closest('li[data-p]');
    if (li) api.invoke('open', li.dataset.p);
  };
  $('#slist').onclick = e => { const li = e.target.closest('li[data-i]'); if (li) api.invoke('cmd', { type: 'previewGo', index: +li.dataset.i }); };
  document.querySelectorAll('.tabs button').forEach(b => b.onclick = () => {
    document.querySelectorAll('.tabs button').forEach(x => x.classList.toggle('on', x === b));
    $('#pane-slides').hidden = b.dataset.tab !== 'slides';
    $('#pane-settings').hidden = b.dataset.tab !== 'settings';
    if (b.dataset.tab === 'settings') { fillDisplays(); fillMics(false); }
  });
  $('#s-display').onchange = e => set({ audienceDisplay: e.target.value });
  $('#s-presOne').onchange = e => set({ presenterOnSingle: e.target.checked });
  $('#s-count').onchange = e => set({ countdownMin: Math.max(0, +e.target.value || 0) });
  $('#s-auto').onchange = e => set({ autoAdvance: Math.max(0, +e.target.value || 0) });
  $('#s-loop').onchange = e => set({ loop: e.target.checked });
  $('#s-res').onchange = e => set({ resolution: e.target.value });
  $('#s-fps').onchange = e => set({ fps: +e.target.value });
  $('#s-aspect').onchange = e => set({ aspect: e.target.value });
  $('#s-hide').onchange = e => set({ hideDeckControls: e.target.checked });
  $('#s-sel').onchange = e => set({ hideSelectors: e.target.value });
  $('#s-mic').onchange = async e => {
    if (e.target.value === '__ask') { await api.invoke('mic:access'); await fillMics(true); return; }
    set({ micId: e.target.value });
  };
  $('#s-dir').onclick = async () => { await api.invoke('chooseDir'); };

  // drag & drop
  let depth = 0;
  addEventListener('dragenter', e => { e.preventDefault(); depth++; document.body.classList.add('dragging'); });
  addEventListener('dragleave', () => { if (--depth <= 0) { depth = 0; document.body.classList.remove('dragging'); } });
  addEventListener('dragover', e => e.preventDefault());
  addEventListener('drop', e => {
    e.preventDefault(); depth = 0; document.body.classList.remove('dragging');
    const f = [...e.dataTransfer.files].find(f => /\.html?$/i.test(f.name));
    if (f) api.invoke('open', api.pathForFile(f));
  });
  addEventListener('keydown', e => {
    if (!st || !st.deck || e.target.matches('input,select,textarea')) return;
    if (e.key === 'Enter' && !e.metaKey && !e.ctrlKey && !e.altKey) api.invoke('show:start', 'play');
    if (e.key === 'ArrowDown' || e.key === 'ArrowRight') api.invoke('cmd', { type: 'previewGo', index: Math.min(st.index + 1, Math.max(0, st.count - 1)) });
    if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') api.invoke('cmd', { type: 'previewGo', index: Math.max(0, st.index - 1) });
  });
}

api.on('state', s => { const firstDeck = !st || (s.deck && (!st.deck || st.deck.path !== s.deck.path)); st = s; render(); if (firstDeck) fillSettings(); else fillSettingsLight(); });
function fillSettingsLight() { const dir = st.saveDir; $('#s-dir').textContent = base(dir) || dir; $('#s-dir').title = dir; }

(async () => { bind(); st = await api.invoke('state'); render(); fillSettings(); fillDisplays(); fillMics(false); })();
