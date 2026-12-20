'use strict';

const { contextBridge, ipcRenderer } = require('electron');

// Privileged launcher contract already consumed by ui/src/features/wallet/launcherBridge.ts.
// No admin websocket ports, keys, or passphrases ever cross into the renderer process.
const launcherBridge = {
  getStatus: () => ipcRenderer.invoke('hh-launcher:get-status'),
  setIdentity: input => ipcRenderer.invoke('hh-launcher:set-identity', input),
  validateInvite: rawInvite => ipcRenderer.invoke('hh-launcher:validate-invite', rawInvite),
  provision: input => ipcRenderer.invoke('hh-launcher:provision', input),
  issueRuntimeSession: () => ipcRenderer.invoke('hh-launcher:issue-runtime-session'),
  runCreditCheck: () => ipcRenderer.invoke('hh-launcher:run-credit-check'),
  reconnect: () => ipcRenderer.invoke('hh-launcher:reconnect'),
  getNetworkHealth: websocketConnected => ipcRenderer.invoke('hh-launcher:get-network-health', websocketConnected === true),
  listServices: () => ipcRenderer.invoke('hh-launcher:list-services'),
  refreshServices: () => ipcRenderer.invoke('hh-launcher:refresh-services'),
  connectService: serviceId => ipcRenderer.invoke('hh-launcher:connect-service', serviceId),
};

const desktopBridge = {
  isDesktop: true,
  getInfo: () => ipcRenderer.invoke('hh-desktop:get-info'),
  getLifecycle: () => ipcRenderer.invoke('hh-desktop:get-lifecycle'),
  retryStartup: () => ipcRenderer.invoke('hh-desktop:retry-startup'),
  restartLocalService: () => ipcRenderer.invoke('hh-desktop:restart-local-service'),
  unlockManualPassphrase: passphrase => ipcRenderer.invoke('hh-desktop:unlock-manual-passphrase', passphrase),
  pickInviteFile: () => ipcRenderer.invoke('hh-desktop:pick-invite-file'),
  getStorageUsage: () => ipcRenderer.invoke('hh-desktop:get-storage-usage'),
  clearMediaCache: () => ipcRenderer.invoke('hh-desktop:clear-media-cache'),
  previewDiagnostics: () => ipcRenderer.invoke('hh-desktop:preview-diagnostics'),
  exportDiagnostics: () => ipcRenderer.invoke('hh-desktop:export-diagnostics'),
  onLifecycleChange: callback => {
    const handler = (_event, snapshot) => callback(snapshot);
    ipcRenderer.on('hh-desktop:lifecycle', handler);
    return () => ipcRenderer.removeListener('hh-desktop:lifecycle', handler);
  },
  onMenuAction: callback => {
    const handler = (_event, action) => callback(action);
    ipcRenderer.on('hh-desktop:menu-action', handler);
    return () => ipcRenderer.removeListener('hh-desktop:menu-action', handler);
  },
};

contextBridge.exposeInMainWorld('__HH_LAUNCHER_BRIDGE__', launcherBridge);
contextBridge.exposeInMainWorld('__HH_DESKTOP__', desktopBridge);
