'use strict';

const { contextBridge, ipcRenderer } = require('electron');

// Narrow bridge. The renderer never sees the API key, ipcRenderer, or Node.
contextBridge.exposeInMainWorld('urchin', {
  info: () => ipcRenderer.invoke('app:info'),
  ensureMediaAccess: (kind) => ipcRenderer.invoke('media:ensure', kind),
  openMediaSettings: (kind) => ipcRenderer.invoke('media:openSettings', kind),
  createSession: (sdp) => ipcRenderer.invoke('session:create', sdp),
  logSdp: (pair) => ipcRenderer.invoke('debug:logSdp', pair),

  // Databank UI. Calls go through main, which checks the role before forwarding
  databank: {
    request: (method, path, body) => ipcRenderer.invoke('databank:request', { method, path, body }),
    access: () => ipcRenderer.invoke('databank:access')
  },
  openInterview: () => ipcRenderer.invoke('interview:open')
});
