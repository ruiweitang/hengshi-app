/**
 * config-store.js
 * 本地配置存储模块：负责读写 userData 目录下的 config.json 与 window-state.json。
 * 所有写入均为原子写入（先写临时文件再重命名），防止意外中断导致配置损坏。
 */

const { app } = require('electron');
const fs = require('fs');
const path = require('path');

/** 配置文件名 */
const CONFIG_FILE = 'config.json';
/** 窗口状态文件名 */
const WINDOW_STATE_FILE = 'window-state.json';

/**
 * 内置应用列表（不可删除）。
 * 恒时知识库为第一个集成的恒时优云服 Web 端应用。
 */
const BUILTIN_APPS = [
  {
    id: 'builtin-kb',
    name: '恒时知识库',
    url: 'https://mykb.1stcs.cn/#/personal/home',
    icon: 'builtin-kb.svg',
    builtin: true
  }
];

/**
 * 获取默认配置对象（首次运行时写入）。
 * @returns {Object} 默认配置
 */
function getDefaultConfig() {
  return {
    apps: BUILTIN_APPS.map((a) => ({ ...a })),
    drawerExpanded: true,
    lastActiveAppId: BUILTIN_APPS[0].id,
    openAtLogin: false
  };
}

/**
 * 获取 config.json 的绝对路径。
 * @returns {string} 配置文件路径
 */
function getConfigPath() {
  return path.join(app.getPath('userData'), CONFIG_FILE);
}

/**
 * 原子写入 JSON 文件：先写临时文件，再 rename 覆盖，防止写坏。
 * @param {string} filePath 目标文件路径
 * @param {Object} data 待写入的数据对象
 */
function writeJsonAtomic(filePath, data) {
  const tmpPath = filePath + '.tmp';
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), 'utf-8');
  fs.renameSync(tmpPath, filePath);
}

/**
 * 读取配置；文件不存在或损坏时返回默认配置并落盘。
 * 会确保内置应用始终存在于应用列表中。
 * @returns {Object} 当前配置
 */
function loadConfig() {
  const filePath = getConfigPath();
  let config = getDefaultConfig();
  try {
    if (fs.existsSync(filePath)) {
      const parsed = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
      config = { ...config, ...parsed };
    }
  } catch (err) {
    console.error('[config-store] 配置读取失败，使用默认配置:', err);
  }
  // 确保内置应用存在（用户无法删除内置应用）
  for (const builtin of BUILTIN_APPS) {
    if (!config.apps.some((a) => a.id === builtin.id)) {
      config.apps.unshift({ ...builtin });
    }
  }
  try {
    writeJsonAtomic(filePath, config);
  } catch (err) {
    console.error('[config-store] 配置写入失败:', err);
  }
  return config;
}

/**
 * 保存配置到 config.json（原子写入）。
 * @param {Object} config 完整配置对象
 */
function saveConfig(config) {
  try {
    writeJsonAtomic(getConfigPath(), config);
  } catch (err) {
    console.error('[config-store] 配置保存失败:', err);
  }
}

/**
 * 获取窗口状态文件绝对路径。
 * @returns {string} 窗口状态文件路径
 */
function getWindowStatePath() {
  return path.join(app.getPath('userData'), WINDOW_STATE_FILE);
}

/**
 * 读取窗口状态（位置/大小/最大化），不存在时返回 null。
 * @returns {Object|null} 窗口状态对象
 */
function loadWindowState() {
  try {
    const filePath = getWindowStatePath();
    if (fs.existsSync(filePath)) {
      return JSON.parse(fs.readFileSync(filePath, 'utf-8'));
    }
  } catch (err) {
    console.error('[config-store] 窗口状态读取失败:', err);
  }
  return null;
}

/**
 * 保存窗口状态（原子写入）。
 * @param {Object} state 窗口状态对象 {x, y, width, height, isMaximized}
 */
function saveWindowState(state) {
  try {
    writeJsonAtomic(getWindowStatePath(), state);
  } catch (err) {
    console.error('[config-store] 窗口状态保存失败:', err);
  }
}

module.exports = {
  BUILTIN_APPS,
  loadConfig,
  saveConfig,
  loadWindowState,
  saveWindowState
};
