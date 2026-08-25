/**
 * update-manager.js
 * 应用自动更新管理器（F5.1 Windows 自动更新 / F5.3 macOS 自动升级）。
 *
 * 基于 electron-updater + GitHub Releases（发布源配置来自 package.json 的 build.publish）。
 *
 * 更新流程：
 * 1. 启动后延时自动检查更新（仅打包版生效，开发模式跳过）；
 * 2. 检测到新版本后自动在后台下载（F5.1）；
 * 3. 下载完成弹窗提示，用户点击「立即重启安装」后退出并自动完成安装（F5.3）；
 * 4. 设置页 / 托盘菜单支持手动检查更新。
 *
 * 平台差异：
 * - Windows（NSIS）：静默下载 + 静默安装，无需签名；
 * - macOS：electron-updater 要求构建产物包含 zip，安装阶段由 Squirrel.Mac 完成。
 *   Squirrel.Mac 依赖有效的代码签名（Developer ID + 公证，见 F5.2）；当前 ad-hoc
 *   签名阶段若安装被系统拦截，会以错误弹窗引导用户到发布页手动下载，保证流程不中断。
 */

const { app, dialog, shell } = require('electron');

/** GitHub Releases 发布页（手动下载兜底入口） */
const RELEASES_URL = 'https://github.com/ruiweitang/hengshi-app/releases';
/** 启动后首次检查更新的延时（毫秒），避开启动高峰 */
const STARTUP_CHECK_DELAY_MS = 8000;
/** 定时复检间隔（毫秒） */
const PERIODIC_CHECK_INTERVAL_MS = 4 * 60 * 60 * 1000;

/**
 * 自动更新是否可用。
 * 仅打包版可用：开发模式（npm start）没有打包生成的 app-update.yml 更新配置。
 * @returns {boolean} 是否可用
 */
function isUpdaterAvailable() {
  return app.isPackaged;
}

/** @type {import('electron-updater').AppUpdater|null} electron-updater 实例（仅打包版加载） */
let autoUpdater = null;
if (isUpdaterAvailable()) {
  // electron-updater 依赖打包产物中的更新配置，仅打包版加载，避免开发模式报错
  ({ autoUpdater } = require('electron-updater'));
}

/* ------------------------------------------------------------------ */
/* 更新状态                                                            */
/* ------------------------------------------------------------------ */

/**
 * 更新状态对象（渲染层只读消费）。
 * status 取值：unsupported（开发模式）| idle（空闲/已是最新）| checking（检查中）
 *              | downloading（下载中）| downloaded（已下载待安装）| error（出错）
 */
const state = {
  status: isUpdaterAvailable() ? 'idle' : 'unsupported',
  version: null,
  percent: 0,
  error: ''
};

/** @type {Function} 主窗口获取器（弹窗父级） */
let getMainWindow = () => null;
/** @type {Function} 设置窗口获取器（状态广播目标） */
let getSettingsWindow = () => null;
/** 当前检查是否由用户手动发起（决定是否弹出结果对话框） */
let pendingManual = false;
/** 已弹出安装提示的版本号（防止同一版本重复弹窗） */
let installPromptedVersion = null;
/** 定时检查的定时器句柄 */
let periodicTimer = null;

/**
 * 获取当前更新状态快照（附加当前版本号，便于设置页展示）。
 * @returns {Object} 状态对象
 */
function getUpdateState() {
  return {
    ...state,
    available: isUpdaterAvailable(),
    currentVersion: app.getVersion()
  };
}

/**
 * 向设置窗口广播最新更新状态（设置窗口未打开时静默跳过）。
 */
function broadcastUpdateState() {
  const win = typeof getSettingsWindow === 'function' ? getSettingsWindow() : null;
  if (win && !win.isDestroyed()) {
    win.webContents.send('update:status', getUpdateState());
  }
}

/* ------------------------------------------------------------------ */
/* 对话框                                                              */
/* ------------------------------------------------------------------ */

/**
 * 获取安全的弹窗父窗口（主窗口已销毁时返回 null，改为应用级弹窗）。
 * @returns {Electron.BrowserWindow|null} 父窗口
 */
function getParentWindow() {
  const win = getMainWindow();
  return win && !win.isDestroyed() ? win : null;
}

/**
 * 弹出「立即重启安装」确认框（F5.1 / F5.3 的安装入口）。
 * 同一版本默认只弹一次；用户选择「稍后」后可通过设置页 / 托盘再次触发。
 * @param {boolean} force 是否强制弹出（忽略同版本去重，用于手动点击入口）
 */
function promptInstall(force = false) {
  if (state.status !== 'downloaded') return;
  if (!force && installPromptedVersion === state.version) return;
  installPromptedVersion = state.version;

  const detail =
    process.platform === 'darwin'
      ? `版本 v${state.version} 已下载完成。点击「立即重启安装」将重启应用并自动完成升级。`
      : `版本 v${state.version} 已下载完成。点击「立即重启安装」将退出应用并自动安装新版本。`;

  dialog
    .showMessageBox(getParentWindow(), {
      type: 'info',
      title: '更新就绪',
      message: `发现新版本 v${state.version}`,
      detail,
      buttons: ['立即重启安装', '稍后'],
      defaultId: 0,
      cancelId: 1
    })
    .then(({ response }) => {
      if (response === 0) {
        installUpdate();
      } else {
        // 用户选择稍后：允许后续从设置页 / 托盘手动再次触发安装
        installPromptedVersion = null;
      }
    })
    .catch((err) => console.error('[update] 弹出安装确认框失败:', err));
}

/**
 * 弹出检查/下载失败提示框（仅手动检查时打扰用户），提供手动下载兜底入口。
 * @param {string} message 错误信息
 */
function showErrorDialog(message) {
  dialog
    .showMessageBox(getParentWindow(), {
      type: 'warning',
      title: '更新失败',
      message: '自动更新未能完成',
      detail: `${message}\n\n请检查网络连接，或前往发布页手动下载最新版本。`,
      buttons: ['前往下载页', '知道了'],
      defaultId: 1,
      cancelId: 1
    })
    .then(({ response }) => {
      if (response === 0) shell.openExternal(RELEASES_URL);
    })
    .catch(() => {});
}

/* ------------------------------------------------------------------ */
/* 核心动作                                                            */
/* ------------------------------------------------------------------ */

/**
 * 检查更新。
 * 手动调用（托盘/设置页）时以对话框反馈结果；静默调用仅更新状态并后台下载。
 * @param {boolean} manual 是否用户手动发起
 * @returns {Promise<Object>} 检查结果 {ok, status, version?, message?}
 */
async function checkForUpdates(manual = false) {
  if (!isUpdaterAvailable()) {
    if (manual) {
      dialog
        .showMessageBox(getParentWindow(), {
          type: 'info',
          title: '检查更新',
          message: '开发模式不支持自动更新',
          detail: '请通过 npm run dist 打包后，在真实安装环境中验证自动更新流程。',
          buttons: ['知道了']
        })
        .catch(() => {});
    }
    return { ok: false, status: 'unsupported', message: '开发模式不支持自动更新' };
  }

  // 已有下载完成的更新：手动触发时直接引导安装
  if (state.status === 'downloaded') {
    if (manual) promptInstall(true);
    return { ok: true, status: 'downloaded', version: state.version };
  }

  pendingManual = manual;
  try {
    await autoUpdater.checkForUpdates();
    return { ok: true, status: state.status, version: state.version };
  } catch (err) {
    pendingManual = false;
    state.status = 'error';
    state.error = err && err.message ? err.message : String(err);
    broadcastUpdateState();
    if (manual) showErrorDialog(state.error);
    return { ok: false, status: 'error', message: state.error };
  }
}

/**
 * 立即重启并安装已下载的更新（F5.1 / F5.3）。
 * Windows：静默运行 NSIS 安装器并自动完成更新；
 * macOS：交由 Squirrel.Mac 重启安装（依赖有效代码签名，失败时走错误兜底）。
 */
function installUpdate() {
  if (!isUpdaterAvailable()) return;
  try {
    // 参数：静默安装 + 安装后自动重启应用
    autoUpdater.quitAndInstall(true, true);
  } catch (err) {
    state.status = 'error';
    state.error = err && err.message ? err.message : String(err);
    broadcastUpdateState();
    showErrorDialog(state.error);
  }
}

/* ------------------------------------------------------------------ */
/* 初始化与事件绑定                                                    */
/* ------------------------------------------------------------------ */

/**
 * 初始化更新管理器：注入窗口获取器、配置自动下载、绑定更新生命周期事件。
 * 由主进程在 app ready 后调用一次。
 * @param {Object} deps 依赖注入 {getMainWindow, getSettingsWindow}
 */
function initUpdater(deps) {
  if (deps && typeof deps.getMainWindow === 'function') getMainWindow = deps.getMainWindow;
  if (deps && typeof deps.getSettingsWindow === 'function') getSettingsWindow = deps.getSettingsWindow;
  if (!isUpdaterAvailable()) {
    broadcastUpdateState();
    return;
  }

  autoUpdater.logger = console;
  autoUpdater.autoDownload = true; // 检测到新版本后自动下载（F5.1）
  autoUpdater.autoInstallOnAppQuit = true; // 用户退出时也尝试安装已下载的更新

  autoUpdater.on('checking-for-update', () => {
    state.status = 'checking';
    state.error = '';
    broadcastUpdateState();
  });

  autoUpdater.on('update-available', (info) => {
    state.status = 'downloading';
    state.version = info && info.version ? info.version : null;
    state.percent = 0;
    state.error = '';
    broadcastUpdateState();
  });

  autoUpdater.on('update-not-available', () => {
    state.status = 'idle';
    state.error = '';
    broadcastUpdateState();
    if (pendingManual) {
      pendingManual = false;
      dialog
        .showMessageBox(getParentWindow(), {
          type: 'info',
          title: '检查更新',
          message: '已是最新版本',
          detail: `当前版本 v${app.getVersion()} 已是最新版本。`,
          buttons: ['知道了']
        })
        .catch(() => {});
    }
  });

  autoUpdater.on('download-progress', (progress) => {
    state.percent = Math.floor(progress && progress.percent ? progress.percent : 0);
    broadcastUpdateState();
  });

  autoUpdater.on('update-downloaded', (info) => {
    state.status = 'downloaded';
    if (info && info.version) state.version = info.version;
    state.percent = 100;
    state.error = '';
    pendingManual = false;
    broadcastUpdateState();
    promptInstall(false);
  });

  autoUpdater.on('error', (err) => {
    const message = err && err.message ? err.message : String(err);
    console.error('[update] 自动更新错误:', message);
    const wasReady = state.status === 'downloaded';
    state.error = message;
    if (!wasReady) state.status = 'error';
    broadcastUpdateState();
    if (pendingManual) {
      pendingManual = false;
      showErrorDialog(message);
    } else if (wasReady) {
      // 下载完成后出错多为安装阶段失败（macOS 未签名/权限等），引导手动下载兜底
      showErrorDialog(message);
    }
  });
}

/**
 * 安排自动检查：启动延时首检 + 周期性复检。
 * 由主进程在 app ready 后调用一次（仅打包版生效）。
 */
function scheduleStartupCheck() {
  if (!isUpdaterAvailable()) return;
  setTimeout(() => {
    checkForUpdates(false).catch(() => {});
  }, STARTUP_CHECK_DELAY_MS);
  if (periodicTimer) clearInterval(periodicTimer);
  periodicTimer = setInterval(() => {
    checkForUpdates(false).catch(() => {});
  }, PERIODIC_CHECK_INTERVAL_MS);
}

/**
 * 注册更新相关 IPC（设置窗口调用）。
 * @param {Electron.IpcMain} ipcMain Electron ipcMain
 */
function registerUpdateIpc(ipcMain) {
  // 手动检查更新（设置页「检查更新」按钮）
  ipcMain.handle('updater:check', () => checkForUpdates(true));
  // 立即重启安装（设置页「立即重启安装」按钮）
  ipcMain.handle('updater:install', () => {
    installUpdate();
    return { ok: true };
  });
}

module.exports = {
  initUpdater,
  scheduleStartupCheck,
  registerUpdateIpc,
  checkForUpdates,
  installUpdate,
  getUpdateState
};
