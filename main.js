/**
 * main.js
 * 恒时工作总台 —— 主进程（桌面能力中枢）
 *
 * 职责：
 * 1. 窗口管理：主窗口（本地壳 + WebContentsView 承载远程应用）、窗口状态记忆
 * 2. 应用抽屉：左侧导航视图，开合状态记忆、深浅色自适应
 * 3. 系统托盘：左键唤回 + 右键菜单（显示主窗口 / 切换应用 / 切换账号 / 设置 / 检查更新 / 开机自启 / 退出）
 * 4. 单实例锁、开机自启、退出清理
 * 5. 本地配置读写（应用列表、账号、窗口状态）与 IPC 服务端
 * 6. 纯 IP / 自签名证书免安全提示
 */

const {
  app,
  BrowserWindow,
  WebContentsView,
  Tray,
  Menu,
  MenuItem,
  nativeTheme,
  nativeImage,
  ipcMain,
  shell,
  session,
  dialog
} = require('electron');
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');
const configStore = require('./config-store');
const accountsStore = require('./accounts-store');
const updateManager = require('./update-manager');

/* ------------------------------------------------------------------ */
/* 全局状态                                                            */
/* ------------------------------------------------------------------ */

/** @type {BrowserWindow|null} 主窗口 */
let mainWindow = null;
/** @type {WebContentsView|null} 左侧应用抽屉视图 */
let drawerView = null;
/** @type {Tray|null} 系统托盘 */
let tray = null;
/** @type {BrowserWindow|null} 设置窗口（单例） */
let settingsWindow = null;
/** @type {Object} 内存中的配置（落盘走 configStore） */
let config = null;
/** 应用视图缓存：appId -> WebContentsView（懒创建，保留各应用登录态/SPA状态） */
const appViews = new Map();
/** 当前激活的应用 id */
let activeAppId = null;
/** 是否正在退出（区分“关闭窗口缩托盘”与“真正退出”） */
let isQuitting = false;

/** 抽屉宽度常量：收起 / 展开 */
const DRAWER_WIDTH_COLLAPSED = 56;
const DRAWER_WIDTH_EXPANDED = 220;

/* ------------------------------------------------------------------ */
/* 基础能力：证书豁免 / 单实例 / 图标路径                               */
/* ------------------------------------------------------------------ */

// 纯 IP / 自签名证书登录不弹安全提示（F3.1）
app.commandLine.appendSwitch('ignore-certificate-errors');

/**
 * 获取托盘图标文件路径。
 * macOS 使用彩色 logo 图标（tray@2x.png 优先，144dpi 保证 Retina 清晰），Windows 使用 ico。
 * 注意：文件名不可包含 "Template"，否则 Electron 会按模板图渲染为单色黑。
 * @returns {string} 托盘图标绝对路径
 */
function getTrayIconPath() {
  if (process.platform === 'darwin') {
    const base = app.isPackaged
      ? process.resourcesPath
      : path.join(__dirname, 'build');
    // Retina 屏优先使用 @2x 彩色图标
    const at2x = path.join(base, 'tray@2x.png');
    return fs.existsSync(at2x) ? at2x : path.join(base, 'tray.png');
  }
  return app.isPackaged
    ? path.join(process.resourcesPath, 'tray.ico')
    : path.join(__dirname, 'build', 'tray.ico');
}

/**
 * 从地址中提取主机标识（展示与同站判断用）。
 * @param {string} address 站点 origin 或 URL
 * @returns {string} 主机标识，解析失败时返回原串
 */
function hostOfAddress(address) {
  try {
    return new URL(address).host || address;
  } catch (_e) {
    return address;
  }
}

/**
 * 托盘菜单「切换账号」入口：
 * - 与当前激活应用同站：通知页面填充指定用户名并聚焦密码框；
 * - 跨站：让当前激活应用视图跳转目标地址（页面侧自动填充逻辑会接管）。
 * @param {Object} account 账号记录 {address, username}
 */
function switchToAccountFromTray(account) {
  const activeApp = config.apps.find((a) => a.id === activeAppId);
  const view = activeAppId ? appViews.get(activeAppId) : null;
  if (!activeApp || !view) return;
  showMainWindow();
  if (hostOfAddress(activeApp.url) === hostOfAddress(account.address)) {
    view.webContents.send('account:fill-username', account.username);
  } else {
    view.webContents.loadURL(account.address);
  }
}

/**
 * 解析应用的图标文件路径（内置图标随包分发，自定义图标存于 userData）。
 * @param {Object} appItem 应用配置项 {id, icon, iconPath}
 * @returns {string} 图标绝对路径
 */
function resolveAppIconPath(appItem) {
  // 自定义图标：绝对路径直接使用
  if (appItem.iconPath) return appItem.iconPath;
  const iconName = appItem.icon || 'default-app.svg';
  if (app.isPackaged) {
    return path.join(process.resourcesPath, 'app-icons', iconName);
  }
  return path.join(__dirname, 'assets', 'app-icons', iconName);
}

/**
 * 将应用配置转换为可发送给渲染层的展示对象（图标转 file:// URL）。
 * @param {Object} appItem 应用配置项
 * @returns {Object} 展示用应用对象
 */
function toDisplayApp(appItem) {
  return {
    id: appItem.id,
    name: appItem.name,
    url: appItem.url,
    builtin: !!appItem.builtin,
    iconUrl: pathToFileURL(resolveAppIconPath(appItem)).toString()
  };
}

/* ------------------------------------------------------------------ */
/* 布局：抽屉 + 应用视图的 bounds 重排                                  */
/* ------------------------------------------------------------------ */

/**
 * 根据窗口尺寸与抽屉开合状态，重排抽屉与所有应用视图的位置。
 * 非激活应用视图隐藏，激活应用占满抽屉右侧区域。
 */
function layoutViews() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const { width, height } = mainWindow.getContentBounds();
  const drawerWidth = config.drawerExpanded
    ? DRAWER_WIDTH_EXPANDED
    : DRAWER_WIDTH_COLLAPSED;

  if (drawerView) {
    drawerView.setBounds({ x: 0, y: 0, width: drawerWidth, height });
  }
  for (const [id, view] of appViews) {
    view.setBounds({
      x: drawerWidth,
      y: 0,
      width: Math.max(0, width - drawerWidth),
      height
    });
    view.setVisible(id === activeAppId);
  }
}

/* ------------------------------------------------------------------ */
/* 应用视图管理                                                        */
/* ------------------------------------------------------------------ */

/**
 * 懒创建应用对应的 WebContentsView（每个应用一个，保留登录态）。
 * 绑定登录自动填充 preload；新窗口请求统一转系统浏览器。
 * @param {Object} appItem 应用配置项
 * @returns {WebContentsView} 应用视图
 */
function ensureAppView(appItem) {
  if (appViews.has(appItem.id)) return appViews.get(appItem.id);

  const view = new WebContentsView({
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  });
  view.setBackgroundColor('#ffffff');
  // 站内 window.open / target=_blank 转系统浏览器，防止壳内弹出不可控窗口
  view.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  view.webContents.loadURL(appItem.url);

  appViews.set(appItem.id, view);
  mainWindow.contentView.addChildView(view);
  return view;
}

/**
 * 销毁指定应用的视图（删除自定义应用时调用）。
 * @param {string} appId 应用 id
 */
function disposeAppView(appId) {
  const view = appViews.get(appId);
  if (!view) return;
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.contentView.removeChildView(view);
  }
  view.webContents.close();
  appViews.delete(appId);
}

/**
 * 打开/切换到指定应用（懒创建视图、显隐切换、记忆激活应用、同步抽屉高亮）。
 * @param {string} appId 应用 id
 */
function switchApp(appId) {
  const appItem = config.apps.find((a) => a.id === appId);
  if (!appItem) return;
  ensureAppView(appItem);
  activeAppId = appId;
  config.lastActiveAppId = appId;
  configStore.saveConfig(config);
  layoutViews();
  if (drawerView) {
    drawerView.webContents.send('app:active-changed', appId);
  }
}

/**
 * 通知抽屉刷新应用列表（增删改应用后调用）。
 */
function notifyDrawerAppsChanged() {
  if (drawerView) {
    drawerView.webContents.send('apps:changed', {
      apps: config.apps.map(toDisplayApp),
      activeAppId
    });
  }
}

/* ------------------------------------------------------------------ */
/* 窗口创建                                                            */
/* ------------------------------------------------------------------ */

/**
 * 创建主窗口：恢复窗口状态、挂载抽屉视图、打开上次激活的应用。
 */
function createMainWindow() {
  const savedState = configStore.loadWindowState();
  const winOptions = {
    width: 1200,
    height: 800,
    minWidth: 900,
    minHeight: 600,
    show: false,
    title: '恒时工作总台',
    webPreferences: { contextIsolation: true, nodeIntegration: false }
  };
  if (savedState && Number.isFinite(savedState.x) && Number.isFinite(savedState.y)) {
    winOptions.x = savedState.x;
    winOptions.y = savedState.y;
    winOptions.width = savedState.width || winOptions.width;
    winOptions.height = savedState.height || winOptions.height;
  }

  mainWindow = new BrowserWindow(winOptions);
  if (savedState && savedState.isMaximized) mainWindow.maximize();

  // 抽屉视图（本地页面，独立 preload 桥接）
  drawerView = new WebContentsView({
    webPreferences: {
      preload: path.join(__dirname, 'ui', 'drawer-preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  });
  drawerView.setBackgroundColor('#00000000');
  mainWindow.contentView.addChildView(drawerView);
  drawerView.webContents.loadFile(path.join(__dirname, 'ui', 'drawer.html'));

  // 窗口尺寸变化时重排
  mainWindow.on('resize', layoutViews);

  // 关闭窗口 = 缩进托盘（真正退出走托盘菜单 / Cmd+Q）
  mainWindow.on('close', (e) => {
    if (!isQuitting) {
      e.preventDefault();
      mainWindow.hide();
      if (process.platform === 'darwin') app.dock.hide();
    }
  });

  mainWindow.once('ready-to-show', () => mainWindow.show());

  // 打开上次激活的应用（默认第一个）
  const lastId = config.apps.some((a) => a.id === config.lastActiveAppId)
    ? config.lastActiveAppId
    : config.apps[0].id;
  // 等抽屉加载后再切换，保证高亮状态正确
  drawerView.webContents.once('did-finish-load', () => switchApp(lastId));
}

/**
 * 保存当前窗口状态（位置/尺寸/最大化）。
 */
function persistWindowState() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const bounds = mainWindow.getBounds();
  configStore.saveWindowState({
    x: bounds.x,
    y: bounds.y,
    width: bounds.width,
    height: bounds.height,
    isMaximized: mainWindow.isMaximized()
  });
}

/**
 * 唤回主窗口（托盘左键 / 第二实例启动时调用）。
 */
function showMainWindow() {
  if (!mainWindow) return;
  if (process.platform === 'darwin') app.dock.show();
  if (!mainWindow.isVisible()) mainWindow.show();
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.focus();
}

/* ------------------------------------------------------------------ */
/* 系统托盘（F1.2：右键菜单切换应用）                                    */
/* ------------------------------------------------------------------ */

/**
 * 构建托盘右键菜单（参考云翰智链布局）：
 * 显示主窗口 / 切换应用 / 切换账号 / 设置 / 检查更新 / 开机自启 / 退出并注销。
 * 每次右键时重建，保证应用列表、账号列表、勾选状态实时最新。
 * @returns {Menu} 托盘菜单
 */
function buildTrayMenu() {
  const menu = new Menu();

  // 显示主窗口
  menu.append(
    new MenuItem({
      label: '显示主窗口',
      click: () => showMainWindow()
    })
  );

  // 切换应用（radio 子菜单，勾选当前激活应用）
  const appSubmenu = new Menu();
  for (const appItem of config.apps) {
    appSubmenu.append(
      new MenuItem({
        label: appItem.name,
        type: 'radio',
        checked: appItem.id === activeAppId,
        click: () => {
          showMainWindow();
          switchApp(appItem.id);
        }
      })
    );
  }
  menu.append(
    new MenuItem({
      label: '切换应用',
      submenu: appSubmenu
    })
  );

  // 切换账号（记忆账号子菜单，无账号时显示禁用占位项）
  const accountSubmenu = new Menu();
  const accounts = accountsStore.getAccounts();
  if (!accounts || accounts.length === 0) {
    accountSubmenu.append(
      new MenuItem({ label: '暂无记忆账号', enabled: false })
    );
  } else {
    for (const account of accounts) {
      accountSubmenu.append(
        new MenuItem({
          label: `${account.username}（${hostOfAddress(account.address)}）`,
          click: () => switchToAccountFromTray(account)
        })
      );
    }
  }
  menu.append(
    new MenuItem({
      label: '切换账号',
      submenu: accountSubmenu
    })
  );

  // 设置
  menu.append(
    new MenuItem({
      label: '设置',
      click: () => openSettingsWindow()
    })
  );

  menu.append(new MenuItem({ type: 'separator' }));

  // 检查更新：走应用内自动更新（F5.1 / F5.3），手动触发带结果反馈
  menu.append(
    new MenuItem({
      label: '检查更新',
      click: () => {
        updateManager.checkForUpdates(true);
      }
    })
  );

  // 开机自启（checkbox，持久化并同步系统登录项）
  menu.append(
    new MenuItem({
      label: '开机自启',
      type: 'checkbox',
      checked: !!config.openAtLogin,
      click: (item) => {
        config.openAtLogin = !!item.checked;
        configStore.saveConfig(config);
        try {
          app.setLoginItemSettings({ openAtLogin: config.openAtLogin });
        } catch (err) {
          console.error('[main] 设置开机自启失败:', err);
        }
      }
    })
  );

  menu.append(new MenuItem({ type: 'separator' }));

  // 退出并注销（退出时清除登录态，下次启动需重新登录）
  menu.append(
    new MenuItem({
      label: '退出并注销',
      click: () => {
        isQuitting = true;
        app.quit();
      }
    })
  );
  return menu;
}

/**
 * 创建系统托盘：左键唤回窗口，右键弹出菜单（不用 setContextMenu，
 * 避免 macOS 上左键也弹菜单的问题）。
 */
function createTray() {
  const iconPath = getTrayIconPath();
  const trayIcon = nativeImage.createFromPath(iconPath);
  // 图标加载失败时托盘会创建为“空图标”（菜单栏不可见），此处显式报错便于定位
  if (trayIcon.isEmpty()) {
    console.error('[hengshi] 托盘图标加载失败，请检查文件是否存在:', iconPath);
    return;
  }
  tray = new Tray(trayIcon);
  tray.setToolTip('恒时工作总台');
  tray.on('click', () => showMainWindow());
  tray.on('right-click', () => {
    tray.popUpContextMenu(buildTrayMenu());
  });
}

/* ------------------------------------------------------------------ */
/* 设置窗口                                                            */
/* ------------------------------------------------------------------ */

/**
 * 打开设置窗口（单例），聚焦已有窗口或新建。
 */
function openSettingsWindow() {
  if (settingsWindow && !settingsWindow.isDestroyed()) {
    settingsWindow.focus();
    return;
  }
  settingsWindow = new BrowserWindow({
    width: 720,
    height: 640,
    minWidth: 600,
    minHeight: 500,
    title: '恒时工作总台 - 设置',
    webPreferences: {
      preload: path.join(__dirname, 'settings-preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  });
  settingsWindow.loadFile(path.join(__dirname, 'settings.html'));
  settingsWindow.on('closed', () => {
    settingsWindow = null;
  });
}

/* ------------------------------------------------------------------ */
/* IPC：抽屉 / 设置窗口 / 远程应用                                      */
/* ------------------------------------------------------------------ */

/**
 * 注册全部 IPC 处理器。
 */
function registerIpcHandlers() {
  /* ---------- 抽屉 ---------- */

  // 获取抽屉初始状态：应用列表、开合状态、激活应用、主题
  ipcMain.handle('drawer:get-state', () => ({
    apps: config.apps.map(toDisplayApp),
    expanded: config.drawerExpanded,
    activeAppId,
    theme: nativeTheme.shouldUseDarkColors ? 'dark' : 'light'
  }));

  // 切换抽屉开合（F2.1：状态记忆）
  ipcMain.handle('drawer:toggle', () => {
    config.drawerExpanded = !config.drawerExpanded;
    configStore.saveConfig(config);
    layoutViews();
    return config.drawerExpanded;
  });

  // 点击抽屉中的应用（F1.1 多应用集成）
  ipcMain.on('drawer:open-app', (_e, appId) => switchApp(appId));

  // 打开设置窗口（F2.5 管理入口）
  ipcMain.on('drawer:open-settings', () => openSettingsWindow());

  /* ---------- 设置窗口 ---------- */

  // 获取设置页数据（含自动更新实时状态，供「软件更新」区块渲染）
  ipcMain.handle('settings:get', () => ({
    apps: config.apps.map(toDisplayApp),
    openAtLogin: config.openAtLogin,
    version: app.getVersion(),
    updateState: updateManager.getUpdateState()
  }));

  // 新增自定义应用（F2.5）
  ipcMain.handle('apps:add', (_e, { name, url }) => {
    const trimmedName = String(name || '').trim();
    const trimmedUrl = String(url || '').trim();
    if (!trimmedName) return { ok: false, error: '请输入应用名称' };
    if (!/^https?:\/\/.+/i.test(trimmedUrl)) {
      return { ok: false, error: '请输入以 http:// 或 https:// 开头的有效地址' };
    }
    const appItem = {
      id: `custom-${Date.now()}`,
      name: trimmedName,
      url: trimmedUrl,
      icon: 'default-app.svg',
      builtin: false
    };
    config.apps.push(appItem);
    configStore.saveConfig(config);
    notifyDrawerAppsChanged();
    return { ok: true, app: toDisplayApp(appItem) };
  });

  // 删除自定义应用（F2.5；内置应用不可删）
  ipcMain.handle('apps:remove', (_e, appId) => {
    const idx = config.apps.findIndex((a) => a.id === appId);
    if (idx < 0) return { ok: false, error: '应用不存在' };
    if (config.apps[idx].builtin) return { ok: false, error: '内置应用不可删除' };
    config.apps.splice(idx, 1);
    configStore.saveConfig(config);
    disposeAppView(appId);
    // 若删除的是当前激活应用，切换到第一个应用
    if (activeAppId === appId) {
      switchApp(config.apps[0].id);
    }
    notifyDrawerAppsChanged();
    return { ok: true };
  });

  // 更新应用图标（F2.6）：选择本地图片 → 复制到 userData/app-icons → 即时生效
  ipcMain.handle('apps:update-icon', async (_e, appId) => {
    const appItem = config.apps.find((a) => a.id === appId);
    if (!appItem) return { ok: false, error: '应用不存在' };
    if (!settingsWindow) return { ok: false, error: '设置窗口未打开' };

    const result = await dialog.showOpenDialog(settingsWindow, {
      title: '选择应用图标',
      buttonLabel: '选择',
      properties: ['openFile'],
      filters: [
        { name: '图片', extensions: ['svg', 'png', 'jpg', 'jpeg', 'webp'] }
      ]
    });
    if (result.canceled || result.filePaths.length === 0) {
      return { ok: false, canceled: true };
    }

    const src = result.filePaths[0];
    const ext = path.extname(src).toLowerCase() || '.png';
    const iconDir = path.join(app.getPath('userData'), 'app-icons');
    fs.mkdirSync(iconDir, { recursive: true });
    const dest = path.join(iconDir, `${appId}${ext}`);
    fs.copyFileSync(src, dest);

    appItem.iconPath = dest;
    appItem.icon = undefined;
    configStore.saveConfig(config);
    notifyDrawerAppsChanged();
    return { ok: true, app: toDisplayApp(appItem) };
  });

  /* ---------- 自动更新（F5.1 / F5.3） ---------- */
  updateManager.registerUpdateIpc(ipcMain);

  // 开机自启开关（F6.1：持久记住）
  ipcMain.handle('autostart:set', (_e, enabled) => {
    config.openAtLogin = !!enabled;
    configStore.saveConfig(config);
    try {
      app.setLoginItemSettings({ openAtLogin: config.openAtLogin });
    } catch (err) {
      console.error('[main] 设置开机自启失败:', err);
    }
    return config.openAtLogin;
  });

  /* ---------- 远程应用（登录与账号） ---------- */

  // 登录动作上报：记录最近账号（F3.2，最多 10 个）
  ipcMain.on('account:login', (_e, { address, username }) => {
    accountsStore.addAccount(address, username);
  });

  // 获取当前站点最近使用的账号（F3.3 自动填充）
  ipcMain.handle('account:get-for-origin', (_e, origin) => {
    const accounts = accountsStore.getAccounts();
    return accounts.find((a) => a.address === origin) || null;
  });

  // 获取全部记忆账号（F3.4 一键切换浮层）
  ipcMain.handle('account:get-all', () => accountsStore.getAccounts());

  // 跨服务器账号切换：让当前激活应用视图打开目标地址
  ipcMain.on('account:open-address', (_e, address) => {
    if (!/^https?:\/\/.+/i.test(String(address || ''))) return;
    if (activeAppId && appViews.has(activeAppId)) {
      appViews.get(activeAppId).webContents.loadURL(address);
    }
  });
}

/* ------------------------------------------------------------------ */
/* 应用生命周期                                                        */
/* ------------------------------------------------------------------ */

// 单实例锁：第二实例启动时唤起已有窗口
const gotTheLock = app.requestSingleInstanceLock();

if (!gotTheLock) {
  // 打包版与开发版（npm start）共用同一 userData 目录，单实例锁互斥：
  // 已有实例在运行时，本实例会立即退出（此时不会创建窗口和托盘图标）。
  // 输出提示便于在终端中排查"启动后无窗口/无托盘图标"的问题。
  console.warn('[hengshi] 检测到「恒时工作总台」已在运行，本实例将退出（两实例共用单实例锁）。');
  console.warn('[hengshi] 如需运行本实例，请先退出已有实例（包括最小化到菜单栏托盘后仍在后台运行的实例）。');
  app.quit();
} else {
  app.on('second-instance', () => showMainWindow());

  app.whenReady().then(() => {
    // 自签 / 无效证书一律放行（F3.1 纯 IP 登录无安全提示）
    session.defaultSession.setCertificateVerifyProc((_request, callback) => {
      callback(0);
    });

    // 移除远程站点的 CSP 响应头，确保登录页注入的账号切换浮层与样式生效
    session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
      const headers = { ...details.responseHeaders };
      for (const key of Object.keys(headers)) {
        if (/^content-security-policy/i.test(key)) delete headers[key];
      }
      callback({ responseHeaders: headers });
    });

    config = configStore.loadConfig();

    // 恢复开机自启设置（F6.1 跨更新/重启保持）
    try {
      app.setLoginItemSettings({ openAtLogin: !!config.openAtLogin });
    } catch (err) {
      console.error('[main] 恢复开机自启设置失败:', err);
    }

    registerIpcHandlers();
    createMainWindow();
    createTray();

    // 自动更新（F5.1 / F5.3）：初始化更新管理器并安排启动自检
    // 窗口获取器以闭包形式注入，保证窗口重建后仍能取到最新实例
    updateManager.initUpdater({
      getMainWindow: () => mainWindow,
      getSettingsWindow: () => settingsWindow
    });
    updateManager.scheduleStartupCheck();

    // 深浅色自适应（F2.3）：主题变化推送给抽屉与设置窗口
    nativeTheme.on('updated', () => {
      const theme = nativeTheme.shouldUseDarkColors ? 'dark' : 'light';
      if (drawerView) drawerView.webContents.send('theme:changed', theme);
      if (settingsWindow && !settingsWindow.isDestroyed()) {
        settingsWindow.webContents.send('theme:changed', theme);
      }
    });

    app.on('activate', () => showMainWindow());
  });
}

// 退出前统一清理（Cmd+Q 等任何退出路径都生效）
app.on('before-quit', () => {
  isQuitting = true;
  persistWindowState();
  if (config) configStore.saveConfig(config);
});

// 退出时清除登录态：清空默认会话的 cookies / localStorage 等存储，
// 确保下次启动后各应用需重新登录；记忆的用户名存于独立文件（accounts.json），不受影响。
let loginStateCleared = false;
app.on('will-quit', (event) => {
  if (loginStateCleared) return;
  // 先阻止本次退出，等存储清理完成后再真正退出
  event.preventDefault();
  loginStateCleared = true;
  session.defaultSession
    .clearStorageData()
    .catch((err) => {
      console.error('[main] 退出清除登录态失败:', err);
    })
    .finally(() => {
      app.quit();
    });
});

app.on('window-all-closed', () => {
  // Windows/Linux 下所有窗口关闭也不退出（常驻托盘）；
  // 主窗口 close 已改为缩托盘，此处仅兜底。
});
