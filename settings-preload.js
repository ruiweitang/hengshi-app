/**
 * settings-preload.js
 * 设置窗口的 IPC 桥接层。
 * 仅通过 contextBridge 暴露受限的设置管理 API。
 */

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('settingsAPI', {
  /**
   * 获取设置页初始数据（应用列表、开机自启状态、版本号）。
   * @returns {Promise<Object>} 设置数据
   */
  get: () => ipcRenderer.invoke('settings:get'),

  /**
   * 新增自定义应用。
   * @param {string} name 应用名称
   * @param {string} url 应用地址
   * @returns {Promise<Object>} {ok, app?, error?}
   */
  addApp: (name, url) => ipcRenderer.invoke('apps:add', { name, url }),

  /**
   * 删除自定义应用（内置应用不可删）。
   * @param {string} appId 应用 id
   * @returns {Promise<Object>} {ok, error?}
   */
  removeApp: (appId) => ipcRenderer.invoke('apps:remove', appId),

  /**
   * 更新应用图标（弹出文件选择对话框）。
   * @param {string} appId 应用 id
   * @returns {Promise<Object>} {ok, app?, canceled?, error?}
   */
  updateIcon: (appId) => ipcRenderer.invoke('apps:update-icon', appId),

  /**
   * 设置开机自启（F6.1，持久记住）。
   * @param {boolean} enabled 是否开机自启
   * @returns {Promise<boolean>} 设置后的状态
   */
  setAutoStart: (enabled) => ipcRenderer.invoke('autostart:set', enabled),

  /**
   * 监听系统深浅色主题变更。
   * @param {Function} cb 回调，参数为 'dark' | 'light'
   */
  onThemeChanged: (cb) => ipcRenderer.on('theme:changed', (_e, theme) => cb(theme))
});
