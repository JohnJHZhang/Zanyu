'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('VaultAPI', {
  // 存储
  loadIndex: () => ipcRenderer.invoke('vault:loadIndex'),
  saveIndex: (obj) => ipcRenderer.invoke('vault:saveIndex', obj),
  loadVault: () => ipcRenderer.invoke('vault:load'),
  saveVault: (obj) => ipcRenderer.invoke('vault:save', obj),
  vaultPath: () => ipcRenderer.invoke('vault:path'),
  vaultStats: () => ipcRenderer.invoke('vault:stats'),

  // 账本维护（备份 / 恢复 / 缓存）
  bootReport: () => ipcRenderer.invoke('vault:bootReport'),
  backupNow: () => ipcRenderer.invoke('vault:backupNow'),
  listBackups: () => ipcRenderer.invoke('vault:listBackups'),
  restoreBackup: (name) => ipcRenderer.invoke('vault:restoreBackup', name),
  purgeCache: () => ipcRenderer.invoke('vault:purgeCache'),

  // 行情与汇率
  fetchQuotes: (list) => ipcRenderer.invoke('quotes:fetch', list),
  fetchFx: (force) => ipcRenderer.invoke('fx:fetch', !!force),

  // 文件
  pickCsv: () => ipcRenderer.invoke('file:pickCsv'),
  saveText: (payload) => ipcRenderer.invoke('file:saveText', payload),
  openExternal: (url) => ipcRenderer.invoke('shell:openExternal', url),
  showItemInFolder: (p) => ipcRenderer.invoke('shell:showItemInFolder', p),
  readClipboard: () => ipcRenderer.invoke('clipboard:read'),

  // 应用信息
  appInfo: () => ipcRenderer.invoke('app:info'),

  // 版本更新
  checkUpdate: (force) => ipcRenderer.invoke('update:check', !!force),
  openReleasePage: () => ipcRenderer.invoke('update:open'),
  openDownload: () => ipcRenderer.invoke('update:download')
});
