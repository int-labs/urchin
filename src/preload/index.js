'use strict';

const { contextBridge, ipcRenderer } = require('electron');

// Narrow bridge. The renderer never sees the API key, ipcRenderer, or Node.
contextBridge.exposeInMainWorld('urchin', {
  info: () => ipcRenderer.invoke('app:info'),
  ensureMediaAccess: (kind) => ipcRenderer.invoke('media:ensure', kind),
  openMediaSettings: (kind) => ipcRenderer.invoke('media:openSettings', kind),
  // The databank's id only: main asks the server for the prompt and returns the brief
  beginInterview: (databankId) => ipcRenderer.invoke('interview:begin', databankId),
  // Connects the call for the interview begun above
  createSession: (sdp) => ipcRenderer.invoke('session:create', sdp),
  logSdp: (pair) => ipcRenderer.invoke('debug:logSdp', pair),
  // The transcript, one finished turn at a time, and the end of the interview
  saveTurn: (turn) => ipcRenderer.invoke('interview:turn', turn),
  endInterview: () => ipcRenderer.invoke('interview:end'),

  // Databank UI. Calls go through main, which checks the role before forwarding
  databank: {
    request: (method, path, body) => ipcRenderer.invoke('databank:request', { method, path, body }),
    access: () => ipcRenderer.invoke('databank:access')
  },
  openInterview: () => ipcRenderer.invoke('interview:open')
});
