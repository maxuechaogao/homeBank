/**
 * UI 诊断（本体 v1.5.0）：收益预估/配置同页、当前生效配置展示、存取款备注字段
 * 使用独立诊断数据库，避免污染正式数据。
 */
const { app, BrowserWindow } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const { DatabaseSync } = require('node:sqlite');

app.disableHardwareAcceleration();

const dbmod = require('../src/main/database');
const auth = require('../src/main/auth');
const ipc = require('../src/main/ipc');
const svc = require('../src/main/services');

const DIAG_DB = path.join(dbmod.DATA_DIR, 'diag-yield-ui.db');
if (fs.existsSync(DIAG_DB)) fs.unlinkSync(DIAG_DB);
const db = new DatabaseSync(DIAG_DB);
db.exec('PRAGMA foreign_keys = ON;');
dbmod.initialize(db);
svc.init(db);
auth.bindDatabase(() => db);
ipc.register(db);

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
  await new Promise(r => setTimeout(r, 800));

  const probe = () => win.webContents.executeJavaScript(`(() => ({
    version: document.getElementById('version')?.textContent,
    activePage: document.querySelector('.page.active')?.id,
    title: document.getElementById('yield_page_title')?.textContent,
    configCardHidden: document.getElementById('yield_config_card')?.hidden,
    activeCycleDays: document.getElementById('active_cycle_days')?.textContent,
    activeRatePercent: document.getElementById('active_rate_percent')?.textContent,
    activeUpdated: document.getElementById('active_config_updated')?.textContent,
    configInput: document.getElementById('config_cycle_days')?.value,
    depositRemark: document.getElementById('deposit_fund_remark')?.dataset?.field,
    withdrawRemark: document.getElementById('withdraw_fund_remark')?.dataset?.field,
    detailHeaders: [...document.querySelectorAll('#activity_tables th')].map(th => th.textContent),
    detailRows: [...document.querySelectorAll('#activity_tables tbody tr')].map(tr => [...tr.querySelectorAll('td')].map(td => td.textContent)),
    nav: [...document.querySelectorAll('nav .nav-item')].map(b => b.dataset.page),
  }))()`);

  svc.services.open_account({ account_login_name: '界面测试', account_password: 'pw' });
  const personal = svc.services.login_personal({ account_login_name: '界面测试', account_password: 'pw' });
  svc.services.deposit_fund({ deposit_record_owner_account: '界面测试', deposit_record_amount: 50, deposit_record_remark: '诊断存款备注' });
  svc.services.withdraw_fund({ withdrawal_record_owner_account: '界面测试', withdrawal_record_amount: 5, withdrawal_record_remark: '诊断取款备注' });
  await win.webContents.executeJavaScript(`(() => {
    session = { session_credential_token: ${JSON.stringify(personal.session_credential_token)}, session_credential_owner_role: 'role_personal_account_holder', session_credential_owner_account: '界面测试' };
    refreshIdentity(); renderNav(); showPage('estimate_yield');
  })()`);
  await new Promise(r => setTimeout(r, 400));
  console.log('[PERSONAL]', JSON.stringify(await probe()));

  const admin = svc.services.login_administrator({ administrator_credential_password: '000000' });
  await win.webContents.executeJavaScript(`(() => {
    session = { session_credential_token: ${JSON.stringify(admin.session_credential_token)}, session_credential_owner_role: 'role_administrator', session_credential_owner_account: null };
    refreshIdentity(); renderNav(); showPage('estimate_yield');
  })()`);
  await new Promise(r => setTimeout(r, 400));
  console.log('[ADMIN]', JSON.stringify(await probe()));

  await win.webContents.executeJavaScript(`(() => {
    session = { session_credential_token: ${JSON.stringify(personal.session_credential_token)}, session_credential_owner_role: 'role_personal_account_holder', session_credential_owner_account: '界面测试' };
    refreshIdentity(); renderNav(); showPage('view_account_activity');
  })()`);
  await new Promise(r => setTimeout(r, 400));
  console.log('[PERSONAL_DETAILS]', JSON.stringify(await probe()));

  db.close();
  if (fs.existsSync(DIAG_DB)) fs.unlinkSync(DIAG_DB);
  setTimeout(() => { app.quit(); }, 300);
});
