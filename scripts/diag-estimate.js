/**
 * 诊断脚本：端到端验证收益预估（含空账户的友好报错）。
 * 用管理员会话调用（管理员拥有个人账户全部权限）。
 * 运行：electron scripts/diag-estimate.js
 */
const { app, BrowserWindow } = require('electron');
const path = require('node:path');
const dbmod = require('../src/main/database');
const ipc = require('../src/main/ipc');

app.whenReady().then(() => {
  const db = dbmod.openDatabase();
  dbmod.initialize(db);
  ipc.register(db);

  const win = new BrowserWindow({
    show: false,
    webPreferences: {
      preload: path.join(__dirname, '../src/preload/preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  win.webContents.on('did-finish-load', async () => {
    await new Promise(r => setTimeout(r, 800));

    // 先以管理员登录拿到会话
    const login = await win.webContents.executeJavaScript(`(async () => {
      return await window.familyBankApi.login_administrator({
        administrator_credential_password: '000000',
        session_credential_token: null,
        access_context_id: 'admin_web',
      });
    })()`);
    if (!login.ok) { console.log('[LOGIN_FAIL]', JSON.stringify(login)); db.close(); app.quit(); return; }
    const token = login.data.session_credential_token;

    const estimate = (owner, days) => `(async () => {
      return await window.familyBankApi.estimate_yield({
        account_login_name: ${JSON.stringify(owner)},
        yield_estimation_target_days: ${days},
        session_credential_token: ${JSON.stringify(token)},
        access_context_id: 'admin_web',
      });
    })()`;

    // 1) 空账户：应返回友好错误，不再崩溃
    console.log('[EMPTY]', JSON.stringify(await win.webContents.executeJavaScript(estimate('', 10))));
    // 2) 不存在的账户：友好错误
    console.log('[MISSING]', JSON.stringify(await win.webContents.executeJavaScript(estimate('不存在的人', 10))));
    // 3) 有效账户 + 30 天：应正常计算
    console.log('[VALID]', JSON.stringify(await win.webContents.executeJavaScript(estimate('马之凡', 30))));

    db.close();
    app.quit();
  });

  win.loadFile(path.join(__dirname, '../src/renderer/index.html'));
});
