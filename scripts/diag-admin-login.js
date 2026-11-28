/**
 * 诊断脚本：端到端验证管理员登录（真实走 IPC → 权限 → 服务）。
 * 运行：electron scripts/diag-admin-login.js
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
    // 直接在渲染进程调用 preload 暴露的 API（等价于点击"进入后台"按钮）
    const result = await win.webContents.executeJavaScript(`(async () => {
      const r = await window.familyBankApi.login_administrator({
        administrator_credential_password: '000000',
        session_credential_token: null,
        access_context_id: 'admin_web',
      });
      return r;
    })()`);
    console.log('[LOGIN_RESULT]', JSON.stringify(result, null, 2));

    // 再用返回的会话执行一个管理员专属动作
    if (result && result.ok) {
      const token = result.data.session_credential_token;
      const cfg = await win.webContents.executeJavaScript(`(async () => {
        const r = await window.familyBankApi.update_yield_configuration({
          yield_configuration_cycle_days: 3,
          yield_configuration_rate_percent: 10,
          session_credential_token: '${token}',
          access_context_id: 'admin_web',
        });
        return r;
      })()`);
      console.log('[ADMIN_ACTION_RESULT]', JSON.stringify(cfg, null, 2));
    }
    db.close();
    app.quit();
  });

  win.loadFile(path.join(__dirname, '../src/renderer/index.html'));
});
