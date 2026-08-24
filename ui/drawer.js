/**
 * drawer.js
 * 应用抽屉渲染逻辑（原生 JS，无框架）。
 * 功能：
 * - 渲染任意数量应用的 SVG 图标列表（F2.2/F2.4）
 * - 箭头按钮开合抽屉并记忆状态（F2.1，状态持久化在主进程）
 * - 点击应用切换到对应远程站点
 * - 深浅色主题自适应（F2.3）
 */

const appListEl = document.getElementById('appList');
const toggleBtn = document.getElementById('toggleBtn');
const addAppBtn = document.getElementById('addAppBtn');
const settingsBtn = document.getElementById('settingsBtn');

/** 当前激活的应用 id（用于高亮） */
let activeAppId = null;

/**
 * 应用深浅色主题。
 * @param {string} theme 'dark' 或 'light'
 */
function applyTheme(theme) {
  document.body.dataset.theme = theme === 'dark' ? 'dark' : 'light';
}

/**
 * 应用抽屉开合状态（切换 body 样式类，名称列显隐由 CSS 控制）。
 * @param {boolean} expanded 是否展开
 */
function applyExpanded(expanded) {
  document.body.classList.toggle('collapsed', !expanded);
}

/**
 * 渲染单个应用条目。
 * @param {Object} app 应用展示对象 {id, name, iconUrl, builtin}
 * @returns {HTMLElement} 应用按钮元素
 */
function renderAppItem(app) {
  const btn = document.createElement('button');
  btn.className = 'app-item';
  btn.dataset.appId = app.id;
  btn.title = app.name;
  btn.setAttribute('role', 'listitem');

  const iconWrap = document.createElement('span');
  iconWrap.className = 'app-icon';
  const img = document.createElement('img');
  img.src = app.iconUrl;
  img.alt = app.name;
  // 图标加载失败时显示默认占位
  img.onerror = () => {
    img.src =
      'data:image/svg+xml;charset=utf-8,' +
      encodeURIComponent(
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><rect width="24" height="24" rx="6" fill="#8a93a5"/><text x="12" y="16" font-size="10" text-anchor="middle" fill="#fff" font-family="sans-serif">应</text></svg>'
      );
  };
  iconWrap.appendChild(img);

  const nameEl = document.createElement('span');
  nameEl.className = 'app-name';
  nameEl.textContent = app.name;

  btn.appendChild(iconWrap);
  btn.appendChild(nameEl);

  btn.addEventListener('click', () => {
    window.drawerAPI.openApp(app.id);
  });
  return btn;
}

/**
 * 全量渲染应用列表（数量不限，动态渲染）。
 * @param {Array} apps 应用展示对象数组
 */
function renderApps(apps) {
  appListEl.innerHTML = '';
  for (const app of apps) {
    appListEl.appendChild(renderAppItem(app));
  }
  highlightActive();
}

/**
 * 根据当前激活应用刷新列表高亮。
 */
function highlightActive() {
  const items = appListEl.querySelectorAll('.app-item');
  for (const item of items) {
    item.classList.toggle('active', item.dataset.appId === activeAppId);
  }
}

/**
 * 初始化：拉取抽屉状态并绑定交互。
 */
async function init() {
  const state = await window.drawerAPI.getState();
  applyTheme(state.theme);
  applyExpanded(state.expanded);
  activeAppId = state.activeAppId;
  renderApps(state.apps);

  // 开合抽屉（F2.1）
  toggleBtn.addEventListener('click', async () => {
    const expanded = await window.drawerAPI.toggle();
    applyExpanded(expanded);
  });

  // 添加应用入口：打开设置页进行应用管理
  addAppBtn.addEventListener('click', () => {
    window.drawerAPI.openSettings();
  });

  // 设置入口（F2.5）
  settingsBtn.addEventListener('click', () => {
    window.drawerAPI.openSettings();
  });

  // 应用列表变更（设置页增删/换图标后实时刷新）
  window.drawerAPI.onAppsChanged(({ apps, activeAppId: newActive }) => {
    activeAppId = newActive;
    renderApps(apps);
  });

  // 激活应用变更（托盘切换等场景同步高亮）
  window.drawerAPI.onActiveChanged((appId) => {
    activeAppId = appId;
    highlightActive();
  });

  // 深浅色自适应（F2.3）
  window.drawerAPI.onThemeChanged((theme) => applyTheme(theme));
}

init();
