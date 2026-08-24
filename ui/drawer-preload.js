/**
 * drawer-preload.js
 * 应用抽屉窗口的 IPC 桥接层。
 * 仅通过 contextBridge 暴露受限 API，不直接暴露 ipcRenderer。
 */

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('drawerAPI', {
  /**
   * 获取抽屉初始状态（应用列表、开合状态、激活应用、主题）。
   * @returns {Promise<Object>} 抽屉状态
   */
  getState: () => ipcRenderer.invoke('drawer:get-state'),

  /**
   * 切换抽屉开合状态（主进程持久化记忆）。
   * @returns {Promise<boolean>} 切换后是否展开
   */
  toggle: () => ipcRenderer.invoke('drawer:toggle'),

  /**
   * 打开指定应用。
   * @param {string} appId 应用 id
   */
  openApp: (appId) => ipcRenderer.send('drawer:open-app', appId),

  /**
   * 打开设置窗口。
   */
  openSettings: () => ipcRenderer.send('drawer:open-settings'),

  /**
   * 监听应用列表变更（设置页增删改应用后）。
   * @param {Function} cb 回调，参数为 {apps, activeAppId}
   */
  onAppsChanged: (cb) => ipcRenderer.on('apps:changed', (_e, data) => cb(data)),

  /**
   * 监听激活应用变更。
   * @param {Function} cb 回调，参数为 appId
   */
  onActiveChanged: (cb) => ipcRenderer.on('app:active-changed', (_e, id) => cb(id)),

  /**
   * 监听系统深浅色主题变更。
   * @param {Function} cb 回调，参数为 'dark' | 'light'
   */
  onThemeChanged: (cb) => ipcRenderer.on('theme:changed', (_e, theme) => cb(theme))
});
