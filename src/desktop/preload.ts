// ══════════════════════════════════════════════════════════════
//  ELECTRON PRELOAD SCRIPT (V3 Architecture)
// ══════════════════════════════════════════════════════════════

import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld('electronAPI', {
    appVersion: '3.0.0',
    platform: process.platform,
    minimize: () => ipcRenderer.send('window-minimize'),
    maximize: () => ipcRenderer.send('window-maximize'),
    close: () => ipcRenderer.send('window-close'),
    openExternal: (url: string) => ipcRenderer.send('open-external', url),
});
