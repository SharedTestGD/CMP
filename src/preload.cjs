const { contextBridge, ipcRenderer } = require('electron');

const on = (ch, fn) => {
  const h = (_e, ...a) => fn(...a);
  ipcRenderer.on(ch, h);
  return () => ipcRenderer.removeListener(ch, h);
};

contextBridge.exposeInMainWorld('cmp', {
  info: () => ipcRenderer.invoke('app:info'),
  settings: {
    get: () => ipcRenderer.invoke('settings:get'),
    defaults: () => ipcRenderer.invoke('settings:defaults'),
    set: (patch, replace) => ipcRenderer.invoke('settings:set', patch, replace),
    onChange: (fn) => on('settings', fn),
  },
  yt: {
    search: (q, filter) => ipcRenderer.invoke('yt:search', q, filter),
    suggest: (q) => ipcRenderer.invoke('yt:suggest', q),
    upNext: (id) => ipcRenderer.invoke('yt:upnext', id),
    playlist: (id) => ipcRenderer.invoke('yt:playlist', id),
    prepare: (id, prio) => ipcRenderer.invoke('yt:prepare', id, prio),
    lastError: (id) => ipcRenderer.invoke('yt:last-error', id),
    backend: (recheck) => ipcRenderer.invoke('yt:backend', recheck),
  },
  lyrics: (song) => ipcRenderer.invoke('lyrics:get', song),
  playlists: {
    get: () => ipcRenderer.invoke('playlists:get'),
    set: (list) => ipcRenderer.invoke('playlists:set', list),
  },
  overlay: {
    set: (opts) => ipcRenderer.invoke('overlay:set', opts),
    get: () => ipcRenderer.invoke('overlay:get'),
    size: (w, h) => ipcRenderer.send('overlay:size', { width: w, height: h }),
    resetPos: () => ipcRenderer.send('overlay:reset-pos'),
    move: (x, y) => ipcRenderer.send('overlay:move', { x, y }),
    bounds: () => ipcRenderer.invoke('overlay:bounds'),
    onState: (fn) => on('overlay:state', fn),
    onEdit: (fn) => on('overlay:edit', fn),
  },
  viz: { send: (frame) => ipcRenderer.send('viz', frame), on: (fn) => on('viz', fn) },
  np: { send: (np) => ipcRenderer.send('np', np), get: () => ipcRenderer.invoke('np:get'), on: (fn) => on('np', fn) },
  win: {
    min: () => ipcRenderer.send('win:min'),
    max: () => ipcRenderer.send('win:max'),
    close: () => ipcRenderer.send('win:close'),
    onState: (fn) => on('win:state', fn),
  },
  onMedia: (fn) => on('media', fn),
});
