/**
 * 移动端 UI/API 诊断：直接用无 preload 的窗口加载 mobile/www，验证全部业务动作与页面。
 */
const { app, BrowserWindow } = require('electron');
const path = require('node:path');

app.disableHardwareAcceleration();

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    show: false,
    webPreferences: { nodeIntegration: false, contextIsolation: true },
  });
  const errors = [];
  win.webContents.on('console-message', (_e, level, message) => {
    if (level >= 2) errors.push(message);
  });
  await win.loadFile(path.join(__dirname, '../mobile/www/index.html'));
  await win.webContents.executeJavaScript(`localStorage.removeItem('family_bank_mobile_db_v1')`);
  await win.webContents.reload();
  await new Promise(r => setTimeout(r, 900));

  const initial = await win.webContents.executeJavaScript(`(() => ({
    version: document.getElementById('version')?.textContent,
    activePage: document.querySelector('.page.active')?.id,
    apiKeys: Object.keys(window.familyBankApi || {}).length,
    hasAutoListener: typeof window.familyBankApi?.onYieldSettlementCompleted === 'function',
  }))()`);
  console.log('[INIT]', JSON.stringify(initial));

  const flow = await win.webContents.executeJavaScript(`(async () => {
    const api = window.familyBankApi;
    const guestCtx = { access_context_id: 'personal_web', session_credential_token: null };
    const out = {};
    out.open = await api.open_account({ account_login_name: '手机测试', account_password: 'pw', ...guestCtx });
    const pl = await api.login_personal({ account_login_name: '手机测试', account_password: 'pw', ...guestCtx });
    out.loginPersonal = pl.ok;
    window.__diagToken = pl.data.session_credential_token;
    const personal = { access_context_id: 'personal_web', session_credential_token: pl.data.session_credential_token };
    out.denyDeposit = await api.deposit_fund({ deposit_record_owner_account: '手机测试', deposit_record_amount: 10, ...personal });
    const al = await api.login_administrator({ administrator_credential_password: '000000', access_context_id: 'admin_web' });
    out.loginAdmin = al.ok;
    const admin = { access_context_id: 'admin_web', session_credential_token: al.data.session_credential_token };
    out.deposit = await api.deposit_fund({ deposit_record_owner_account: '手机测试', deposit_record_amount: 100, deposit_record_remark: '手机存款备注', ...admin });
    out.withdraw = await api.withdraw_fund({ withdrawal_record_owner_account: '手机测试', withdrawal_record_amount: 20, withdrawal_record_remark: '手机取款备注', ...personal });
    out.config = await api.view_yield_configuration({ ...personal });
    out.denyConfig = await api.update_yield_configuration({ yield_configuration_cycle_days: 9, yield_configuration_rate_percent: 20, ...personal });
    out.estimate = await api.estimate_yield({ account_login_name: '手机测试', yield_estimation_target_days: 7, ...personal });
    out.activity = await api.view_account_activity({ account_login_name: '手机测试', ...personal });
    out.viewAll = await api.view_all_account_data({ account_login_name: '手机测试', ...admin });
    out.modifyPrincipal = await api.modify_account_principal_total({ account_login_name: '手机测试', account_principal_total: 200, ...admin });
    out.modifyYield = await api.modify_account_yield({ account_login_name: '手机测试', account_yield_accrued_total: 5, ...admin });
    out.resetPassword = await api.reset_account_password({ account_login_name: '手机测试', account_password: 'newpw', ...admin });
    out.settleNotDue = await api.settle_yield_cycle({ yield_configuration_id: 'yield_configuration_global', account_login_name: '手机测试', ...admin });
    return out;
  })()`);
  console.log('[FLOW]', JSON.stringify({
    open: flow.open.ok,
    loginPersonal: flow.loginPersonal,
    denyDeposit: !flow.denyDeposit.ok && flow.denyDeposit.code,
    loginAdmin: flow.loginAdmin,
    deposit: flow.deposit.ok && flow.deposit.data.deposit_record_remark,
    withdraw: flow.withdraw.ok && flow.withdraw.data.withdrawal_record_remark,
    config: flow.config.ok && `${flow.config.data.yield_configuration_cycle_days}天/${flow.config.data.yield_configuration_rate_percent}%`,
    denyConfig: !flow.denyConfig.ok && flow.denyConfig.code,
    estimate: flow.estimate.ok && flow.estimate.data.yield_estimation_result_cycle_count,
    activity: flow.activity.ok && flow.activity.data.deposit_record.map(r => r.deposit_record_remark),
    viewAll: flow.viewAll.ok,
    modifyPrincipal: flow.modifyPrincipal.ok && flow.modifyPrincipal.data.account_principal_total,
    modifyYield: flow.modifyYield.ok && flow.modifyYield.data.account_yield_accrued_total,
    resetPassword: flow.resetPassword.ok,
    settleNotDueRejected: !flow.settleNotDue.ok && /未到期/.test(flow.settleNotDue.error),
  }, null, 0));

  await win.webContents.executeJavaScript(`(() => {
    session = {
      session_credential_token: window.__diagToken,
      session_credential_owner_role: 'role_personal_account_holder',
      session_credential_owner_account: '手机测试',
    };
    refreshIdentity(); renderNav(); showPage('view_account_activity');
  })()`).catch(() => {});
  await new Promise(r => setTimeout(r, 300));
  const ui = await win.webContents.executeJavaScript(`(() => ({
    activePage: document.querySelector('.page.active')?.id,
    detailHeaders: [...document.querySelectorAll('#activity_tables th')].map(th => th.textContent),
  }))()`);
  console.log('[UI]', JSON.stringify(ui));
  console.log('[ERRORS]', JSON.stringify(errors));

  setTimeout(() => app.quit(), 300);
});
