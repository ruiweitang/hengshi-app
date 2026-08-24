/**
 * settings.js
 * 设置窗口渲染逻辑（原生 JS）。
 * 功能：
 * - 应用列表展示、新增/删除自定义应用（F2.5）
 * - 更换应用图标（F2.6，文件选择由主进程对话框完成）
 * - 开机自启开关（F6.1）
 * - 关于信息
 */

const appListEl = document.getElementById('appList');
const newNameInput = document.getElementById('newAppName');
const newUrlInput = document.getElementById('newAppUrl');
const addAppBtn = document.getElementById('addAppBtn');
const formErrorEl = document.getElementById('formError');
const autoStartSwitch = document.getElementById('autoStartSwitch');
const versionTextEl = document.getElementById('versionText');

/** 防抖锁：避免重复提交 */
let busy = false;

/**
 * 应用深浅色主题。
 * @param {string} theme 'dark' 或 'light'
 */
function applyTheme(theme) {
  document.body.dataset.theme = theme === 'dark' ? 'dark' : 'light';
}

/**
 * 显示表单错误提示。
 * @param {string} msg 错误文案（空串表示清除）
 */
function showFormError(msg) {
  formErrorEl.textContent = msg || '';
}

/**
 * 渲染应用管理列表。
 * @param {Array} apps 应用展示对象数组
 */
function renderAppList(apps) {
  appListEl.innerHTML = '';
  for (const app of apps) {
    const row = document.createElement('div');
    row.className = 'app-row';

    const icon = document.createElement('img');
    icon.src = app.iconUrl;
    icon.alt = app.name;
    icon.onerror = () => {
      icon.src =
        'data:image/svg+xml;charset=utf-8,' +
        encodeURIComponent(
          '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48"><rect width="48" height="48" rx="12" fill="#8a93a5"/></svg>'
        );
    };

    const info = document.createElement('div');
    info.className = 'info';
    const nameEl = document.createElement('div');
    nameEl.className = 'name';
    nameEl.textContent = app.name;
    const urlEl = document.createElement('div');
    urlEl.className = 'url';
    urlEl.textContent = app.url;
    urlEl.title = app.url;
    info.appendChild(nameEl);
    info.appendChild(urlEl);

    row.appendChild(icon);
    row.appendChild(info);

    // 内置应用标识（不可删除）
    if (app.builtin) {
      const tag = document.createElement('span');
      tag.className = 'tag-builtin';
      tag.textContent = '内置';
      row.appendChild(tag);
    }

    // 更换图标按钮（F2.6）
    const iconBtn = document.createElement('button');
    iconBtn.textContent = '更换图标';
    iconBtn.addEventListener('click', async () => {
      if (busy) return;
      busy = true;
      try {
        const result = await window.settingsAPI.updateIcon(app.id);
        if (result && result.ok) {
          await refreshApps();
        }
      } finally {
        busy = false;
      }
    });
    row.appendChild(iconBtn);

    // 删除按钮（仅自定义应用）
    if (!app.builtin) {
      const delBtn = document.createElement('button');
      delBtn.className = 'danger';
      delBtn.textContent = '删除';
      delBtn.addEventListener('click', async () => {
        if (busy) return;
        if (!window.confirm(`确定删除应用「${app.name}」吗？`)) return;
        busy = true;
        try {
          const result = await window.settingsAPI.removeApp(app.id);
          if (result && result.ok) {
            await refreshApps();
          } else {
            showFormError(result ? result.error : '删除失败');
          }
        } finally {
          busy = false;
        }
      });
      row.appendChild(delBtn);
    }

    appListEl.appendChild(row);
  }
}

/**
 * 重新拉取应用列表并渲染（增删改后刷新）。
 */
async function refreshApps() {
  const data = await window.settingsAPI.get();
  renderAppList(data.apps);
}

/**
 * 初始化设置页：加载数据、绑定交互。
 */
async function init() {
  const data = await window.settingsAPI.get();
  renderAppList(data.apps);
  autoStartSwitch.checked = !!data.openAtLogin;
  versionTextEl.textContent = `版本：${data.version}`;

  // 开机自启开关（F6.1）
  autoStartSwitch.addEventListener('change', async () => {
    const enabled = await window.settingsAPI.setAutoStart(autoStartSwitch.checked);
    autoStartSwitch.checked = !!enabled;
  });

  // 新增自定义应用（F2.5）
  addAppBtn.addEventListener('click', async () => {
    if (busy) return;
    showFormError('');
    busy = true;
    try {
      const result = await window.settingsAPI.addApp(
        newNameInput.value,
        newUrlInput.value
      );
      if (result.ok) {
        newNameInput.value = '';
        newUrlInput.value = '';
        await refreshApps();
      } else {
        showFormError(result.error);
      }
    } finally {
      busy = false;
    }
  });

  // 回车快捷添加
  newUrlInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') addAppBtn.click();
  });

  // 深浅色自适应
  window.settingsAPI.onThemeChanged((theme) => applyTheme(theme));
}

init();
