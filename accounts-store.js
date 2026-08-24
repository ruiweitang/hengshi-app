/**
 * accounts-store.js
 * 最近登录账号存储模块：最多保存 10 个最近使用过的账号（地址 + 用户名），
 * 超出时按最近使用顺序淘汰最旧的账号。出于安全考虑，不存储密码。
 */

const { app } = require('electron');
const fs = require('fs');
const path = require('path');

/** 账号文件名 */
const ACCOUNTS_FILE = 'accounts.json';
/** 最多保存的账号数量 */
const MAX_ACCOUNTS = 10;

/**
 * 获取账号文件绝对路径。
 * @returns {string} 账号文件路径
 */
function getAccountsPath() {
  return path.join(app.getPath('userData'), ACCOUNTS_FILE);
}

/**
 * 读取全部已记忆账号，按最近使用时间倒序排列。
 * @returns {Array<{address:string, username:string, lastUsedAt:number}>} 账号列表
 */
function getAccounts() {
  try {
    const filePath = getAccountsPath();
    if (fs.existsSync(filePath)) {
      const list = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
      if (Array.isArray(list)) {
        return list.sort((a, b) => (b.lastUsedAt || 0) - (a.lastUsedAt || 0));
      }
    }
  } catch (err) {
    console.error('[accounts-store] 账号读取失败:', err);
  }
  return [];
}

/**
 * 将账号列表写回磁盘（原子写入）。
 * @param {Array} accounts 账号列表
 */
function writeAccounts(accounts) {
  try {
    const filePath = getAccountsPath();
    const tmpPath = filePath + '.tmp';
    fs.writeFileSync(tmpPath, JSON.stringify(accounts, null, 2), 'utf-8');
    fs.renameSync(tmpPath, filePath);
  } catch (err) {
    console.error('[accounts-store] 账号写入失败:', err);
  }
}

/**
 * 新增或更新一条账号记录。
 * - 同一地址同一用户名已存在：仅刷新最近使用时间（自动置顶）。
 * - 不存在：插入到列表最前。
 * - 超过 MAX_ACCOUNTS 条时淘汰最旧的账号。
 * @param {string} address 服务器地址（站点 origin）
 * @param {string} username 用户名
 * @returns {Array} 更新后的账号列表
 */
function addAccount(address, username) {
  if (!address || !username) return getAccounts();
  const normalizedUsername = String(username).trim();
  if (!normalizedUsername) return getAccounts();

  let accounts = getAccounts();
  const idx = accounts.findIndex(
    (a) => a.address === address && a.username === normalizedUsername
  );
  if (idx >= 0) {
    accounts[idx].lastUsedAt = Date.now();
  } else {
    accounts.unshift({
      address,
      username: normalizedUsername,
      lastUsedAt: Date.now()
    });
  }
  // 按最近使用排序并限制最多 10 条（淘汰最旧）
  accounts.sort((a, b) => b.lastUsedAt - a.lastUsedAt);
  if (accounts.length > MAX_ACCOUNTS) {
    accounts = accounts.slice(0, MAX_ACCOUNTS);
  }
  writeAccounts(accounts);
  return accounts;
}

/**
 * 获取最近一次使用的账号（用于登录页自动填充）。
 * @returns {{address:string, username:string}|null} 最近账号，无记录时返回 null
 */
function getLastAccount() {
  const accounts = getAccounts();
  return accounts.length > 0 ? accounts[0] : null;
}

module.exports = {
  getAccounts,
  addAccount,
  getLastAccount
};
