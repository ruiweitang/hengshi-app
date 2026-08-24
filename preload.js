/**
 * preload.js
 * 远程应用视图的页面桥接层（登录与账号管理）。
 *
 * 职责（对应功能要求模块三）：
 * 1. 识别登录页表单（MutationObserver + 定时器，适配 Vue SPA 动态渲染）
 * 2. 自动填充上次使用的账号用户名（F3.3，仅用户名，不保存/不填充密码）
 * 3. 捕获登录动作并上报主进程，记录最近账号（F3.2，最多 10 个）
 * 4. 注入账号切换浮层，支持已记忆账号一键切换（F3.4）
 */

const { contextBridge, ipcRenderer } = require('electron');

/* ------------------------------------------------------------------ */
/* 桥接 API（暴露给隔离世界之外的能力仅限于 IPC 调用）                   */
/* ------------------------------------------------------------------ */

const accountAPI = {
  /**
   * 获取当前站点最近使用的账号。
   * @param {string} origin 站点 origin
   * @returns {Promise<Object|null>} 账号记录
   */
  getLastForOrigin: (origin) => ipcRenderer.invoke('account:get-for-origin', origin),

  /**
   * 获取全部已记忆账号。
   * @returns {Promise<Array>} 账号列表
   */
  getAllAccounts: () => ipcRenderer.invoke('account:get-all'),

  /**
   * 上报登录动作（记录最近账号）。
   * @param {string} address 站点 origin
   * @param {string} username 用户名
   */
  reportLogin: (address, username) =>
    ipcRenderer.send('account:login', { address, username }),

  /**
   * 打开其它服务器地址（跨服务器账号切换）。
   * @param {string} address 目标地址
   */
  openAddress: (address) => ipcRenderer.send('account:open-address', address)
};

contextBridge.exposeInMainWorld('hengshiAccount', accountAPI);

/* ------------------------------------------------------------------ */
/* 以下逻辑运行在隔离世界，可直接访问 DOM                                */
/* ------------------------------------------------------------------ */

/** 当前站点 origin（作为账号归属标识） */
const CURRENT_ORIGIN = window.location.origin;

/** 浮层根节点 */
let panelRoot = null;
/** 浮层账号列表容器 */
let panelList = null;
/** 浮层是否展开 */
let panelOpen = false;
/** 当前是否存在登录表单 */
let loginFormPresent = false;
/** 是否已绑定过全局事件 */
let globalListenersBound = false;
/** 登录表单上跟踪到的最近用户名（手动输入与自动填充实时记录，登录成功时据此上报记忆） */
let trackedUsername = '';

/**
 * 判断元素当前是否可见（非 display:none / visibility:hidden，且有尺寸）。
 * @param {HTMLElement} el DOM 元素
 * @returns {boolean} 是否可见
 */
function isVisible(el) {
  if (!el) return false;
  const rect = el.getBoundingClientRect();
  if (rect.width === 0 && rect.height === 0) return false;
  const style = window.getComputedStyle(el);
  return style.visibility !== 'hidden' && style.display !== 'none';
}

/**
 * 判断是否为文本类输入框（候选用户名框）。
 * @param {HTMLInputElement} el 输入框
 * @returns {boolean} 是否为文本类输入框
 */
function isTextLikeInput(el) {
  if (!el || el.tagName !== 'INPUT') return false;
  const type = (el.type || 'text').toLowerCase();
  return ['text', 'email', 'tel', 'url'].includes(type);
}

/**
 * 在页面中查找密码输入框（登录表单的定位锚点）。
 * @returns {HTMLInputElement[]} 可见的密码输入框列表
 */
function findPasswordInputs() {
  return Array.from(document.querySelectorAll('input[type="password"]')).filter(isVisible);
}

/**
 * 根据密码框定位其用户名输入框：
 * 优先同表单内、文档顺序在密码框之前的最近文本输入框；
 * 否则退化为全文档范围内向前查找。
 * @param {HTMLInputElement} passwordInput 密码输入框
 * @returns {HTMLInputElement|null} 用户名输入框
 */
function findUsernameInput(passwordInput) {
  const form = passwordInput.form;
  const scope = form ? Array.from(form.elements) : Array.from(document.querySelectorAll('input'));
  const idx = scope.indexOf(passwordInput);
  for (let i = idx - 1; i >= 0; i--) {
    const el = scope[i];
    if (isTextLikeInput(el) && isVisible(el)) return el;
  }
  // 兜底：全文档逆序查找密码框之前的可见文本输入框
  const all = Array.from(document.querySelectorAll('input'));
  const globalIdx = all.indexOf(passwordInput);
  for (let i = globalIdx - 1; i >= 0; i--) {
    if (isTextLikeInput(all[i]) && isVisible(all[i])) return all[i];
  }
  return null;
}

/**
 * 以框架可感知的方式设置输入框值：
 * 使用原生 value setter + 派发 input/change 事件，触发 Vue 等框架响应式更新。
 * @param {HTMLInputElement} input 目标输入框
 * @param {string} value 要填充的值
 */
function setNativeValue(input, value) {
  const proto = Object.getPrototypeOf(input);
  const descriptor = Object.getOwnPropertyDescriptor(proto, 'value');
  if (descriptor && descriptor.set) {
    descriptor.set.call(input, value);
  } else {
    input.value = value;
  }
  input.dispatchEvent(new Event('input', { bubbles: true }));
  input.dispatchEvent(new Event('change', { bubbles: true }));
}

/**
 * 从登录表单上下文中读取当前用户名值。
 * @param {HTMLInputElement} passwordInput 密码输入框
 * @returns {string} 用户名（可能为空串）
 */
function readUsername(passwordInput) {
  const usernameInput = findUsernameInput(passwordInput);
  return usernameInput ? usernameInput.value.trim() : '';
}

/**
 * 上报一次登录动作（用户名非空才记录）。
 * @param {HTMLInputElement} passwordInput 密码输入框
 */
function reportLoginAttempt(passwordInput) {
  const username = readUsername(passwordInput);
  if (username) {
    accountAPI.reportLogin(CURRENT_ORIGIN, username);
  }
}

/* ------------------------------------------------------------------ */
/* 账号切换浮层（F3.4）                                                */
/* ------------------------------------------------------------------ */

/**
 * 注入浮层样式（仅一次）。
 */
function ensurePanelStyle() {
  if (document.getElementById('hs-account-style')) return;
  const style = document.createElement('style');
  style.id = 'hs-account-style';
  style.textContent = `
    .hs-panel-root { position: fixed; right: 16px; bottom: 16px; z-index: 2147483647;
      font-family: -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif; font-size: 13px; }
    .hs-panel-toggle { display: flex; align-items: center; gap: 6px; padding: 7px 12px;
      border: none; border-radius: 999px; background: rgba(47,111,237,0.92); color: #fff;
      cursor: pointer; box-shadow: 0 2px 10px rgba(0,0,0,0.18); user-select: none; }
    .hs-panel-toggle:hover { background: rgba(47,111,237,1); }
    .hs-panel-list { display: none; position: absolute; right: 0; bottom: 44px; width: 260px;
      max-height: 300px; overflow-y: auto; background: #fff; color: #2b2f36;
      border-radius: 10px; box-shadow: 0 6px 24px rgba(0,0,0,0.22); padding: 6px; }
    .hs-panel-list.open { display: block; }
    .hs-panel-title { padding: 6px 8px 4px; color: #8a93a5; font-size: 12px; }
    .hs-account-item { display: flex; flex-direction: column; gap: 2px; padding: 8px;
      border-radius: 8px; cursor: pointer; }
    .hs-account-item:hover { background: #eef3fd; }
    .hs-account-user { font-weight: 600; }
    .hs-account-host { color: #8a93a5; font-size: 12px; word-break: break-all; }
    .hs-account-empty { padding: 12px 8px; color: #8a93a5; }
  `;
  document.documentElement.appendChild(style);
}

/**
 * 从地址中提取主机标识（展示用）。
 * @param {string} address 站点 origin 或 URL
 * @returns {string} 主机标识
 */
function hostOf(address) {
  try {
    return new URL(address).host || address;
  } catch (_e) {
    return address;
  }
}

/**
 * 渲染浮层中的账号列表。
 * @param {Array} accounts 账号列表
 */
function renderPanelAccounts(accounts) {
  if (!panelList) return;
  panelList.innerHTML = '';
  const title = document.createElement('div');
  title.className = 'hs-panel-title';
  title.textContent = '切换账号（仅填充用户名）';
  panelList.appendChild(title);

  if (!accounts || accounts.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'hs-account-empty';
    empty.textContent = '暂无记忆账号';
    panelList.appendChild(empty);
    return;
  }

  for (const account of accounts) {
    const item = document.createElement('div');
    item.className = 'hs-account-item';

    const userEl = document.createElement('div');
    userEl.className = 'hs-account-user';
    userEl.textContent = account.username;

    const hostEl = document.createElement('div');
    hostEl.className = 'hs-account-host';
    hostEl.textContent = hostOf(account.address);

    item.appendChild(userEl);
    item.appendChild(hostEl);
    item.addEventListener('click', () => {
      switchToAccount(account);
      panelOpen = false;
      panelList.classList.remove('open');
    });
    panelList.appendChild(item);
  }
}

/**
 * 一键切换到目标账号（F3.4）：
 * - 同站点账号：自动填充用户名并聚焦密码框
 * - 跨服务器账号：通知主进程打开目标地址
 * @param {Object} account 账号记录 {address, username}
 */
async function switchToAccount(account) {
  if (account.address === CURRENT_ORIGIN) {
    const passwordInputs = findPasswordInputs();
    if (passwordInputs.length === 0) return;
    const passwordInput = passwordInputs[0];
    const usernameInput = findUsernameInput(passwordInput);
    if (usernameInput) setNativeValue(usernameInput, account.username);
    passwordInput.focus();
  } else {
    accountAPI.openAddress(account.address);
  }
}

/**
 * 托盘菜单「切换账号」同站填充：主进程通知填充指定用户名。
 * 仅当页面存在登录表单（密码框）时生效：填充用户名、记录跟踪值并聚焦密码框。
 */
ipcRenderer.on('account:fill-username', (_e, username) => {
  if (!username) return;
  const passwordInput = findPasswordInputs()[0];
  if (!passwordInput) return;
  const usernameInput = findUsernameInput(passwordInput);
  if (usernameInput) {
    setNativeValue(usernameInput, username);
    trackedUsername = username;
  }
  passwordInput.focus();
});

/**
 * 创建/确保账号切换浮层存在。
 */
function ensureAccountPanel() {
  if (panelRoot) return;
  ensurePanelStyle();

  panelRoot = document.createElement('div');
  panelRoot.className = 'hs-panel-root';

  const toggle = document.createElement('button');
  toggle.className = 'hs-panel-toggle';
  toggle.type = 'button';
  toggle.innerHTML = '<span>&#128100;</span><span>切换账号</span>';

  panelList = document.createElement('div');
  panelList.className = 'hs-panel-list';

  toggle.addEventListener('click', async () => {
    panelOpen = !panelOpen;
    if (panelOpen) {
      const accounts = await accountAPI.getAllAccounts();
      renderPanelAccounts(accounts);
    }
    panelList.classList.toggle('open', panelOpen);
  });

  panelRoot.appendChild(panelList);
  panelRoot.appendChild(toggle);
  document.documentElement.appendChild(panelRoot);
}

/**
 * 移除账号切换浮层（登录成功后页面不再有密码框时调用）。
 */
function removeAccountPanel() {
  if (panelRoot && panelRoot.parentNode) {
    panelRoot.parentNode.removeChild(panelRoot);
  }
  panelRoot = null;
  panelList = null;
  panelOpen = false;
}

/* ------------------------------------------------------------------ */
/* 登录表单检测与自动填充                                               */
/* ------------------------------------------------------------------ */

/**
 * 处理检测到的密码输入框：
 * 1. 为其用户名框绑定输入跟踪（实时记录最近用户名，供登录成功时上报）；
 * 2. 用户名框为空时自动填充已记忆的用户名（F3.3）。
 * 以用户名框上的 hsTracked 标记防止重复绑定；
 * 回填在「新表单会话」或「用户名框首次出现」时触发，
 * 修复 SPA 退出登录后复用旧元素导致不再回填的问题。
 * @param {HTMLInputElement} passwordInput 密码输入框
 * @param {boolean} isNewSession 是否为新的登录表单会话（密码框由无到有）
 */
async function handleLoginForm(passwordInput, isNewSession) {
  const usernameInput = findUsernameInput(passwordInput);
  if (!usernameInput) return;

  // 首次见到该用户名框：绑定输入跟踪（setNativeValue 派发的 input 事件同样会被记录）
  let justBound = false;
  if (usernameInput.dataset.hsTracked !== '1') {
    justBound = true;
    usernameInput.dataset.hsTracked = '1';
    usernameInput.addEventListener('input', () => {
      trackedUsername = usernameInput.value.trim();
    });
    if (usernameInput.value) trackedUsername = usernameInput.value.trim();
  }

  // 回填时机：新表单会话（含退出登录后表单重现）或用户名框延迟渲染首次出现；
  // 仅空值时填充，避免覆盖用户正在输入的内容
  if ((isNewSession || justBound) && !usernameInput.value) {
    const last = await accountAPI.getLastForOrigin(CURRENT_ORIGIN);
    // 再次确认仍为空（异步返回期间用户可能已开始输入）
    if (last && last.username && !usernameInput.value) {
      setNativeValue(usernameInput, last.username);
      trackedUsername = last.username;
    }
  }
}

/**
 * 周期性检测登录表单：发现密码框则触发跟踪绑定、自动填充并显示切换浮层；
 * 密码框消失（登录成功）后移除浮层并上报跟踪到的用户名，确保账号必被记忆。
 */
async function detectLoginForm() {
  const passwordInputs = findPasswordInputs();
  if (passwordInputs.length > 0) {
    const isNewSession = !loginFormPresent;
    loginFormPresent = true;
    for (const input of passwordInputs) {
      await handleLoginForm(input, isNewSession);
    }
    ensureAccountPanel();
  } else if (loginFormPresent) {
    loginFormPresent = false;
    removeAccountPanel();
    // 登录成功兜底上报（F3.2）：SPA 登录可能不触发 submit/click 捕获，此处保证记忆
    if (trackedUsername) {
      accountAPI.reportLogin(CURRENT_ORIGIN, trackedUsername);
    }
  }
}

/**
 * 绑定全局登录动作捕获（表单 submit / 登录按钮点击）。
 * 使用捕获阶段，避免被页面自身事件处理阻断。
 */
function bindGlobalListeners() {
  if (globalListenersBound) return;
  globalListenersBound = true;

  // 表单提交（F3.2 账号捕获）
  document.addEventListener(
    'submit',
    (e) => {
      const form = e.target;
      if (!form || !form.querySelector) return;
      const passwordInput = Array.from(
        form.querySelectorAll('input[type="password"]')
      ).find(isVisible);
      if (passwordInput) reportLoginAttempt(passwordInput);
    },
    true
  );

  // 登录按钮点击（兼容非 form 提交的 SPA 登录）
  document.addEventListener(
    'click',
    (e) => {
      const target = e.target && e.target.closest ? e.target.closest('button, input[type="submit"], [role="button"]') : null;
      if (!target) return;
      const text = (target.textContent || target.value || '').trim();
      const isSubmitType =
        target.type === 'submit' || /登\s*录|登入|立即登录|sign\s*in|log\s*in/i.test(text);
      if (!isSubmitType) return;
      // 仅当页面存在登录表单时才上报
      const passwordInput = findPasswordInputs()[0];
      if (passwordInput) reportLoginAttempt(passwordInput);
    },
    true
  );
}

/**
 * 初始化：绑定事件、启动检测（MutationObserver + 定时器双保险，
 * 适配 Vue SPA 异步渲染的登录表单）。
 */
function init() {
  bindGlobalListeners();

  const observer = new MutationObserver(() => {
    // DOM 频繁变化时节流检测
    if (observer.timer) return;
    observer.timer = setTimeout(() => {
      observer.timer = null;
      detectLoginForm();
    }, 300);
  });
  observer.observe(document.documentElement, { childList: true, subtree: true });

  // 定时器兜底：SPA 可能以非 DOM 变更方式延迟渲染
  setInterval(detectLoginForm, 1000);
  detectLoginForm();
}

// SPA 路由切换后重新评估（hash/history 变化）
window.addEventListener('hashchange', () => setTimeout(detectLoginForm, 500));
window.addEventListener('popstate', () => setTimeout(detectLoginForm, 500));

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', init);
} else {
  init();
}
