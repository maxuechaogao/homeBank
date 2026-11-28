/**
 * UI 诊断：注册真实 IPC + 复用主程序窗口配置，验证 C 端交互改造
 * 1) guest 态：登录页可见、导航三项
 * 2) 个人登录后：导航无 deposit_fund
 * 3) 管理员登录后：导航含 deposit_fund（办理存款）
 */
const { app, BrowserWindow, ipcMain } = require('electron');
const path = require('node:path');
const fs = require('node:fs');

app.disableHardwareAcceleration();

// 初始化真实后端（复用主程序模块）
const dbmod = require('../src/main/database');
const auth = require('../src/main/auth');
const ipc = require('../src/main/ipc');
const { DatabaseSync } = require('node:sqlite');
const db = new DatabaseSync(path.join(dbmod.DATA_DIR, 'family-bank.db'));
db.exec('PRAGMA foreign_keys = ON;');
dbmod.initialize(db);
auth.bindDatabase(() => db);
ipc.register(db);

// 源码级断言：个人页面集合不含存款
const rsrc = fs.readFileSync(path.join(__dirname, '../src/renderer/renderer.js'), 'utf8');
const hsrc = fs.readFileSync(path.join(__dirname, '../src/renderer/index.html'), 'utf8');
const personalBlock = rsrc.match(/personal:\s*\[([^\]]+)\]/)[1];
const adminBlock = rsrc.match(/admin:\s*\[([^\]]+)\]/)[1];
console.log('[SRC] personal 含 deposit_fund:', /deposit_fund/.test(personalBlock), '(期望 false)');
console.log('[SRC] admin 含 deposit_fund:', /deposit_fund/.test(adminBlock), '(期望 true)');
// 本体 v1.4.0：记支出移除，收支明细查询筛选
console.log('[SRC] personal 含 record_expense:', /record_expense/.test(personalBlock), '(期望 false)');
console.log('[SRC] admin 含 record_expense:', /record_expense/.test(adminBlock), '(期望 false)');
console.log('[SRC] admin 含 transaction_details:', /transaction_details/.test(adminBlock), '(期望 true)');
console.log('[SRC] 无 doExpense 函数:', !/function doExpense/.test(rsrc), '(期望 true)');
console.log('[SRC] 记支出页面已删除:', !/page-record_expense/.test(hsrc || ''), '(期望 true)');
// 自动结算断言
console.log('[SRC] settle 标签为自动结算:', /settle_yield_cycle:\s*\['自动结算'/.test(rsrc), '(期望 true)');
console.log('[SRC] 自动结算说明卡:', /已开启自动结算/.test(hsrc), '(期望 true)');
console.log('[SRC] 按存款日期说明:', /从存款日期起算/.test(hsrc), '(期望 true)');
const psrc = fs.readFileSync(path.join(__dirname, '../src/preload/preload.js'), 'utf8');
console.log('[SRC] preload 自动结算监听:', /onYieldSettlementCompleted/.test(psrc), '(期望 true)');

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    show: false,
    webPreferences: {
      preload: path.join(__dirname, '../src/preload/preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });
  await win.loadFile(path.join(__dirname, '../src/renderer/index.html'));
  await new Promise(r => setTimeout(r, 1000));

  const probe = async () => win.webContents.executeJavaScript(`(() => ({
    apiKeys: Object.keys(window.familyBankApi || {}).length,
    hasAutoSettleListener: typeof window.familyBankApi?.onYieldSettlementCompleted === 'function',
    autoCardText: document.querySelector('#page-settle_yield_cycle .info-card')?.innerText?.slice(0, 40) || null,
    settleNavLabel: [...document.querySelectorAll('.nav-item')].find(n => /自动结算/.test(n.innerText))?.innerText || null,
    detailNavLabel: [...document.querySelectorAll('.nav-item')].find(n => /收支明细/.test(n.innerText))?.innerText || null,
    hasExpenseTab: [...document.querySelectorAll('.tabs button')].some(b => b.dataset.tab === 'expense'),
    hasAllTab: [...document.querySelectorAll('.tabs button')].some(b => b.dataset.tab === 'all'),
    hasFilterBar: !!document.querySelector('#activity_filter'),
    activePage: document.querySelector('.page.active')?.id || null,
    nav: [...document.querySelectorAll('nav .nav-item')].map(b => b.dataset.page),
    version: document.getElementById('version')?.textContent,
    identity: document.getElementById('identity')?.textContent,
    title: document.querySelector('.page.active h1')?.textContent,
    toastOk: !!document.getElementById('toast-root'),
  }))()`);
  console.log('[GUEST]', JSON.stringify(await probe()));

  // 个人登录
  const pl = await win.webContents.executeJavaScript(`(async () => {
    const r = await window.familyBankApi.login_personal({ account_login_name: '马之凡', account_password: '000000', session_credential_token: null, access_context_id: 'personal_web' });
    return { ok: r.ok, err: r.error || null };
  })()`);
  console.log('[LOGIN_PERSONAL]', JSON.stringify(pl));
  // 注入个人会话到页面并触发渲染（不依赖账号密码，纯验证导航逻辑）
  await win.webContents.executeJavaScript(`(() => {
    session = { session_credential_token: 'x', session_credential_owner_role: 'role_personal_account_holder', session_credential_owner_account: '测试用户' };
    refreshIdentity(); renderNav(); showPage('view_account_activity');
  })()`);
  await new Promise(r => setTimeout(r, 300));
  console.log('[PERSONAL_VIEW]', JSON.stringify(await probe()));

  // 管理员登录
  const al = await win.webContents.executeJavaScript(`(async () => {
    const r = await window.familyBankApi.login_administrator({ administrator_credential_password: '000000', session_credential_token: null, access_context_id: 'admin_web' });
    return { ok: r.ok, err: r.error || null };
  })()`);
  console.log('[LOGIN_ADMIN]', JSON.stringify(al));
  if (al.ok) {
    await win.webContents.executeJavaScript(`(async () => {
      const r = await window.familyBankApi.login_administrator({ administrator_credential_password: '000000', session_credential_token: null, access_context_id: 'admin_web' });
      session = { session_credential_token: r.data.session_credential_token, session_credential_owner_role: r.data.session_credential_owner_role, session_credential_owner_account: r.data.session_credential_owner_account };
      refreshIdentity(); renderNav(); showPage('view_all_account_data');
    })()`);
    await new Promise(r => setTimeout(r, 300));
    console.log('[ADMIN_VIEW]', JSON.stringify(await probe()));
  }

  db.close();
  setTimeout(() => app.quit(), 300);
});
