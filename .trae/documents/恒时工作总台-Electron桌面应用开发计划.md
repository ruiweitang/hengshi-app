# 恒时工作总台 —— Electron 桌面应用开发计划（第一阶段）

## 一、摘要

开发一款名为「恒时工作总台」的 All-in-One 桌面客户端（Electron 壳），将多个恒时优云服 Web 端页面（首个为恒时知识库 `https://mykb.1stcs.cn/#/personal/home`）聚合到左侧应用抽屉中访问。

**本阶段（第一阶段）交付范围**：
- P0 核心：双/多应用集成（F1.1）、托盘切换应用（F1.2）、纯 IP 登录（F3.1）、最近账号记忆（F3.2）、账号自动填充（F3.3）、一键切换账号（F3.4）、开机自启（F6.1）
- P1 重点：应用抽屉全部功能（F2.1~F2.6）
- 打包：macOS arm64（M 系列）/ macOS x64（Intel）/ Windows x64 / Windows ia32（32 位）四平台安装包
- CI：GitHub Actions 打 tag 自动构建并上传 GitHub Releases
- 按工作区规则同步更新 `doc/功能说明.md`

**第二阶段（本次不实现，仅列入路线图）**：
- F4.1~F4.3 UDP 组播局域网自动发现
- F5.1/F5.3 electron-updater 自动更新（分发渠道已按 GitHub Releases 预留）
- F5.2 macOS Developer ID 签名 + 苹果公证（需证书凭据）
- F5.4 旧版迁移提示、F5.5 下载链接分发页
- F7 品牌图标细化（本阶段先用占位图标，结构预留）

## 二、现状分析

| 项 | 现状 |
|---|---|
| 项目代码 | 空仓库，仅有 `doc/功能要求.md`、`doc/参考架构.md`、`README.md` |
| 参考架构 | Electron 壳直接 `loadURL` 远程站点；主进程 + preload + 本地设置窗口；原生 JS 无框架；electron-builder 打包；配置存 `userData` |
| 用户决策 | 壳 UI 用**原生 JS**；**分阶段交付**；更新分发走 **GitHub Releases** |
| 关键差异 | 参考架构主窗口直接加载远程站点；本项目需要**左侧应用抽屉**，因此采用「主窗口本地壳 + WebContentsView 承载多个远程应用」的布局，远程站点不进 iframe（参考架构已验证 X-Frame-Options 限制） |

## 三、技术选型（已确认）

| 项 | 选型 | 说明 |
|---|---|---|
| 运行时 | Electron ^43 | 与参考架构一致，WebContentsView API 已稳定 |
| 打包 | electron-builder ^26 | 产出 dmg / NSIS exe |
| CI | GitHub Actions | tag `v*` 触发，三 runner 出四平台包 |
| 壳 UI | 原生 HTML/CSS/JS | 无构建工具，极简 |
| 本地存储 | `userData` 下 JSON 文件 | 与参考架构一致，与代码分离 |

## 四、架构设计

### 4.1 进程与窗口结构

```
主进程 main.js（桌面能力中枢）
├── 主窗口 BrowserWindow
│   ├── WebContentsView #drawer  → 本地 ui/drawer.html（左侧应用抽屉，原生JS）
│   └── WebContentsView #app-N   → 远程应用页面（每个应用一个 view，懒创建、切换显隐，保留各应用登录态/SPA状态）
├── 设置窗口 BrowserWindow（按需打开）→ settings.html（应用管理/开机自启/关于）
├── 系统托盘（左键唤回 + 右键菜单：应用切换/设置/退出）
└── IPC 服务端（应用列表、账号列表、配置、窗口控制）

preload.js          → 注入到每个远程应用 view：登录表单识别、自动填充、账号捕获、账号切换浮层
settings-preload.js → 设置窗口桥接
```

**抽屉布局方案**：主窗口不加载远程页面，抽屉与内容区均用 `mainWindow.contentView.addChildView()` 管理。抽屉收起 56px / 展开 220px，宽度变化时重排应用 view 的 bounds。

### 4.2 目录结构（新增文件）

```
hengshiAPP/
├── package.json              # 依赖 + electron-builder 配置 + 脚本
├── main.js                   # 主进程：窗口/托盘/配置/账号/IPC
├── config-store.js           # userData JSON 配置读写模块（含函数级注释）
├── accounts-store.js         # 最近账号存储模块（最多10个，LRU 淘汰）
├── preload.js                # 远程应用：登录页自动填充 + 账号捕获 + 切换浮层
├── settings.html             # 设置窗口页面
├── settings.js               # 设置窗口逻辑（原生JS）
├── settings-preload.js       # 设置窗口 IPC 桥接
├── ui/
│   ├── drawer.html           # 应用抽屉页面
│   ├── drawer.css            # 抽屉样式（深浅色变量）
│   └── drawer.js             # 抽屉逻辑（原生JS，SVG图标渲染/开合/切换）
├── assets/
│   ├── app-icons/            # 内置应用 SVG 图标（知识库图标）+ 自定义图标存放
│   └── default-app.svg       # 默认应用图标
├── build/
│   ├── icon.icns             # macOS 应用图标（占位，后续可换品牌图标）
│   ├── icon.ico              # Windows 应用图标
│   ├── icon.png              # 1024px 通用图标
│   └── trayTemplate.png      # macOS 托盘模板图标（黑色+透明，32px@2x）
│   └── tray.ico              # Windows 托盘图标
├── .github/workflows/release.yml
└── doc/功能说明.md           # 按规则更新功能说明 + 开发日志
```

### 4.3 本地数据（`userData` 目录）

| 文件 | 内容 | 对应功能 |
|---|---|---|
| `config.json` | 应用列表（内置+自定义：id/名称/URL/图标路径）、抽屉展开状态、上次激活应用、主题 | F2.1~F2.6 |
| `accounts.json` | 最近账号（`{address, username, lastUsedAt}`，最多 10 条，按最近使用淘汰） | F3.2~F3.4 |
| `window-state.json` | 窗口位置/大小/最大化 | 窗口记忆 |

> 安全原则：**不存储密码**（与参考架构一致），只记用户名。

### 4.4 内置应用

| 应用 | URL | 备注 |
|---|---|---|
| 恒时知识库 | `https://mykb.1stcs.cn/#/personal/home` | 内置，不可删除，图标为 SVG |

架构上应用数量不受限（F2.4），抽屉可渲染任意数量应用；内置应用 + 自定义应用统一存 `config.json`。

## 五、第一阶段任务分解（按实施顺序）

### 任务 1：项目脚手架
- `npm init`，依赖：`electron ^43`（dev）、`electron-builder ^26`（dev）
- scripts：`start` / `dist:mac-arm` / `dist:mac-x64` / `dist:win-x64` / `dist:win-ia32` / `dist:all`
- **文件**：`package.json`

### 任务 2：配置与账号存储模块
- `config-store.js`：读写 `config.json`（原子写入：写临时文件再重命名），首次运行写入默认应用列表（恒时知识库）
- `accounts-store.js`：`addAccount(address, username)`（已存在则更新 lastUsedAt 并置顶；超过 10 条淘汰最旧）、`getAccounts()`、`getLastAccount()`
- 所有函数带函数级注释
- **文件**：`config-store.js`、`accounts-store.js`

### 任务 3：主进程核心（main.js）
- 单实例锁（`requestSingleInstanceLock`，第二实例唤起已有窗口）
- 窗口创建：恢复 `window-state.json` 位置尺寸；`mainWindow.contentView` 挂载抽屉 view + 当前应用 view
- **纯 IP/自签证书无安全提示（F3.1）**：
  - `app.commandLine.appendSwitch('ignore-certificate-errors')`
  - `session.defaultSession.setCertificateVerifyProc((req, cb) => cb(0))`
  - 允许 http 与 https 混合内容导航（不拦截 `will-navigate` 到用户配置的地址）
- 应用 view 管理：`openApp(appId)` 懒创建 WebContentsView（共享 `session.defaultSession`，绑定 `preload.js`），切换 = 显隐 view + 重排 bounds；每个 view `setWindowOpenHandler` 将 `target=_blank` 转系统浏览器
- 托盘：左键 `click` 唤回窗口、右键 `popUpContextMenu`（不用 `setContextMenu`，参考架构经验）；右键菜单含「切换到某应用」列表项（F1.2）、打开设置、退出
- 开机自启（F6.1）：`app.setLoginItemSettings({openAtLogin})`，持久化到 `config.json`
- 深浅色：`nativeTheme` 监听，向抽屉 view 推送主题（F2.3）
- 退出时保存窗口状态；`before-quit` 统一清理
- **文件**：`main.js`

### 任务 4：应用抽屉（F2.1~F2.6）
- `ui/drawer.html/css/js`（原生 JS）：
  - 箭头按钮开合（56px ↔ 220px），展开态显示应用名称，收起态仅图标；状态经 IPC 存入 `config.json`，重启记忆（F2.1）
  - 应用列表以 **SVG 图标**渲染（`<img src="*.svg">` 或内联 SVG），清晰无失真（F2.2）
  - 点击应用 → IPC 通知主进程切换/创建对应 view
  - 底部固定「设置」入口（齿轮图标）
  - 深浅色：CSS 变量两套主题，经 `nativeTheme` 消息切换（F2.3）
  - 应用数量不限，列表动态渲染（F2.4）
- **文件**：`ui/drawer.html`、`ui/drawer.css`、`ui/drawer.js`

### 任务 5：登录与账号管理（F3.1~F3.4）
- `preload.js`（注入每个远程应用 view）：
  - MutationObserver + 定时器识别登录表单（通用策略：定位 `input[type=password]`，取其前方/同表单的文本输入框为用户名框），适配 Vue SPA 动态渲染
  - 进入登录页自动填充**上次账号用户名**（原生 setter + `input` 事件触发框架响应式，参考架构验证过的写法）（F3.3）
  - 捕获用户名输入与登录动作（登录按钮点击/表单提交）→ `ipcRenderer.send('account:login', {address, username})` → 主进程写 `accounts.json`（F3.2）
  - 登录页注入**账号切换浮层**（小面板列出已记忆账号，含地址+用户名）；点击某账号 → 自动填充用户名并聚焦密码框（F3.4）；跨服务器账号则先通知主进程切换应用地址
  - 仅填充用户名，**不保存/不填充密码**
- **文件**：`preload.js`

### 任务 6：设置窗口（F2.5、F2.6、F6.1）
- `settings.html/js/settings-preload.js`（原生 JS）：
  - **自定义应用管理**：列表展示全部应用（内置标记不可删），新增/删除自定义应用（名称 + URL），保存后抽屉实时刷新（F2.5）
  - **应用图标更新**：为任意应用选择本地图片（经主进程 `dialog.showOpenDialog` 选取，复制到 `userData/app-icons/`），更换后抽屉即时生效（F2.6）
  - **开机自启开关**（F6.1）
  - 关于信息（版本、应用名「恒时工作总台」）
- 主进程对应 IPC：`apps:list/add/remove/update-icon`、`autostart:get/set`
- **文件**：`settings.html`、`settings.js`、`settings-preload.js`

### 任务 7：四平台打包配置（electron-builder）
- `package.json` `build` 段：
  - `appId: com.hengshi.workstation`，`productName: 恒时工作总台`
  - macOS：`target: [{target:"dmg", arch:["x64","arm64"]}]`，签名暂用 ad-hoc（`identity: "-"`，公证留到第二阶段）；产物含 arm64（M 系列）与 x64（Intel）
  - Windows：`target: [{target:"nsis", arch:["x64","ia32"]}]`，产物含 64 位与 32 位
  - NSIS：`oneClick:false, allowToChangeInstallationDirectory:true`
  - `extraResources`：图标资源（运行时从 `process.resourcesPath` 读取）
  - `publish: {provider:"github"}`（为第二阶段自动更新预留）
- 图标：`build/icon.icns / icon.ico / icon.png / trayTemplate.png`（占位图标，先生成简洁的「恒」字标，第二阶段换品牌图标不影响结构）
- **文件**：`package.json`（build 段）、`build/` 目录

### 任务 8：GitHub Actions 发布流水线
- `.github/workflows/release.yml`：
  - 触发：push tag `v*`
  - job 1（macos-latest）：`electron-builder --mac --x64 --arm64 --publish always`
  - job 2（windows-latest）：`electron-builder --win --x64 --ia32 --publish always`
  - secrets：`GH_TOKEN`（electron-builder 26 发布必需）
- **文件**：`.github/workflows/release.yml`

### 任务 9：文档与收尾
- 按工作区规则将本阶段功能整理为用户可读格式写入 `doc/功能说明.md`，注明开发日志（日期、版本、内容）
- 本地验证后输出验收清单对照（见第七节）

## 六、关键实现要点 / 规避参考架构中的坑

1. 托盘用「左键 click 唤回 + 右键 popUpContextMenu」，不用 `setContextMenu`
2. macOS 托盘图标用模板图标（黑色+透明 32px@2x），命名 `trayTemplate.png`
3. 远程站点不进 iframe，用 WebContentsView 直接 `loadURL`
4. SPA 自动填充用「原生 value setter + dispatch input 事件」触发 Vue 响应式
5. 登录页识别用 MutationObserver + 定时器兜底，防 SPA 异步渲染
6. 配置写入用临时文件+重命名，防写坏
7. 窗口打开新窗口（`window.open`）统一转系统默认浏览器，防止壳内弹出不可控窗口
8. electron-builder 26 发布 GitHub 需要 `GH_TOKEN`

## 七、验证步骤

1. **开发运行**：`npm install && npm start`，验证抽屉开合、应用加载、深浅色切换
2. **登录链路**：在知识库页验证自动填充上次用户名、账号切换浮层、账号列表写入 `accounts.json` 且 ≤10 条
3. **设置窗口**：增删自定义应用、换图标、开机自启开关，验证抽屉实时更新与重启记忆
4. **托盘**：左键唤回、右键菜单切换应用
5. **本地打包**（Mac 上）：`npm run dist:mac-arm` 与 `dist:mac-x64`，安装 dmg 验证启动与功能；Windows 包经 GitHub Actions 产出（本地可用 `dist:win-x64` 冒烟构建验证配置）
6. **纯 IP 验证**：在设置中添加一个 `http://内网IP:端口` 应用，确认打开时无证书/安全警告弹窗（F3.1）
7. **验收对照**：逐条核对 F1.1、F1.2、F2.1~F2.6、F3.1~F3.4、F6.1 的验收要点

## 八、假设与依赖

| 项 | 假设/依赖 |
|---|---|
| 应用数量 | 文档 F1.1 两个应用名称均为「恒时工作总台」占位重复；本阶段内置 1 个应用（恒时知识库），架构支持任意数量，后续提供第二个应用 URL 即可直接配置 |
| 密码策略 | 遵循参考架构：不存储密码，仅记忆用户名 |
| macOS 签名 | 第一阶段 ad-hoc 签名（本机可用，分发需右键打开）；Developer ID + 公证需用户提供证书与 Apple 账号，列入第二阶段 |
| GitHub 仓库 | 发布流水线需要仓库已创建且配置 `GH_TOKEN` secret；仓库设为 public 后下载链接可访问（F5.5 第二阶段） |
| Electron 版本 | 按参考架构采用 Electron 43；若 npm 上最新稳定版不同，取 ^43 可用最新版 |
| 知识库站点结构 | 登录表单识别采用通用策略（password 输入框定位），不硬编码选择器，站点改版时仅需调整识别策略 |
