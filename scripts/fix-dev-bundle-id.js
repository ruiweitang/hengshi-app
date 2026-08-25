/**
 * fix-dev-bundle-id.js
 *
 * macOS Tahoe（macOS 26）托盘兼容修复脚本（postinstall 自动执行）。
 *
 * 背景：
 *   Electron 官方开发版 Electron.app 使用通用 Bundle ID「com.github.electron」。
 *   macOS Tahoe 存在系统缺陷：当该通用标识下注册了多个不同版本/路径的
 *   Electron.app 时，系统无法将进程映射回正确的 bundle，导致托盘（状态栏）
 *   图标被隐藏，且不会出现在「系统设置 → 控制中心」的菜单栏条目列表中。
 *
 * 解决方案：
 *   安装依赖后，将本项目 node_modules 内开发版 Electron.app 的 Bundle ID
 *   改写为独立标识「com.hengshi.workstation.dev」，并重新进行 ad-hoc 签名、
 *   重新注册到 Launch Services，使系统能够正确映射进程。
 *
 * 说明：
 *   - 仅在 macOS 平台执行，其他平台直接跳过；
 *   - 打包产物不受影响（electron-builder 会使用 build.appId 生成独立标识）；
 *   - 脚本任何异常都不会阻断 npm install。
 */

const { execSync } = require('child_process');
const fs = require('fs');
const path = require('path');

/** 开发版 Electron.app 使用的独立 Bundle ID */
const DEV_BUNDLE_ID = 'com.hengshi.workstation.dev';

/** Launch Services 注册工具路径 */
const LSREGISTER =
  '/System/Library/Frameworks/CoreServices.framework/Versions/A/Frameworks/' +
  'LaunchServices.framework/Versions/A/Support/lsregister';

/**
 * 读取 Electron.app 当前的 CFBundleIdentifier。
 * @param {string} plistPath Info.plist 文件路径
 * @returns {string|null} 当前 Bundle ID，读取失败返回 null
 */
function readBundleId(plistPath) {
  try {
    return execSync(
      `/usr/libexec/PlistBuddy -c "Print :CFBundleIdentifier" "${plistPath}"`,
      { encoding: 'utf8' }
    ).trim();
  } catch (err) {
    return null;
  }
}

/**
 * 执行修复主流程：改写 Bundle ID → 清理扩展属性 → 重签名 → 重新注册。
 * @param {string} appPath 开发版 Electron.app 的绝对路径
 */
function fixBundleId(appPath) {
  const plistPath = path.join(appPath, 'Contents', 'Info.plist');

  // 已经是独立标识则无需处理（幂等）
  if (readBundleId(plistPath) === DEV_BUNDLE_ID) {
    console.log(`[fix-dev-bundle-id] 已是独立标识，跳过：${DEV_BUNDLE_ID}`);
    return;
  }

  // 1. 改写 Bundle ID 为独立标识
  execSync(
    `/usr/libexec/PlistBuddy -c "Set :CFBundleIdentifier ${DEV_BUNDLE_ID}" "${plistPath}"`,
    { stdio: 'inherit' }
  );

  // 2. 清理扩展属性（否则 codesign 会报 resource fork 错误）
  execSync(`xattr -cr "${appPath}"`, { stdio: 'inherit' });

  // 3. ad-hoc 重签名，保证 bundle 密封资源完整
  execSync(`codesign --force --deep --sign - "${appPath}"`, { stdio: 'inherit' });

  // 4. 强制重新注册到 Launch Services，刷新进程→bundle 映射
  if (fs.existsSync(LSREGISTER)) {
    execSync(`"${LSREGISTER}" -f "${appPath}"`, { stdio: 'inherit' });
  }

  console.log(`[fix-dev-bundle-id] 已修复：${DEV_BUNDLE_ID}`);
}

/** 入口：仅 macOS 需要修复，任何异常仅告警不阻断安装 */
function main() {
  if (process.platform !== 'darwin') return;

  const appPath = path.join(
    __dirname, '..', 'node_modules', 'electron', 'dist', 'Electron.app'
  );
  if (!fs.existsSync(appPath)) return;

  try {
    fixBundleId(appPath);
  } catch (err) {
    console.warn('[fix-dev-bundle-id] 修复失败（不影响安装）:', err.message);
  }
}

main();
