'use strict';
const { contextBridge, ipcRenderer, webUtils } = require('electron');

const INVOKE = ['state', 'settings:get', 'settings:set', 'displays', 'open', 'recent:remove', 'show:start', 'reveal', 'openPath', 'chooseDir',
  'webview:register', 'notes:save', 'cmd', 'mic:access', 'rec:prepare', 'rec:start', 'rec:audioStarted', 'rec:pause', 'rec:resume', 'rec:stop', 'rec:cancel'];
const SEND = ['overlay', 'rec:audio', 'test:shot', 'test:done'];
const ON = ['state', 'key', 'rec'];

contextBridge.exposeInMainWorld('podium', {
  invoke: (ch, ...a) => INVOKE.includes(ch) ? ipcRenderer.invoke(ch, ...a) : Promise.reject(new Error('blocked channel ' + ch)),
  send: (ch, ...a) => { if (SEND.includes(ch)) ipcRenderer.send(ch, ...a); },
  on: (ch, cb) => { if (ON.includes(ch)) ipcRenderer.on(ch, (e, ...a) => cb(...a)); },
  pathForFile: f => { try { return webUtils.getPathForFile(f); } catch (e) { return ''; } },
  platform: process.platform
});
