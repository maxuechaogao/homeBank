/**
 * 诊断脚本：以与主程序相同配置加载页面，抓取渲染进程状态与控制台错误。
 * 运行：electron scripts/diag-renderer.js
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

  win.webContents.on('console-message', (evt, level, message, line, source) => {
    console.log('[console] level=' + level + ' msg=' + message + ' @' + source + ':' + line);
  });
  win.webContents.on('did-fail-load', (evt, code, desc) => {
    console.log('[did-fail-load]', code, desc);
  });

  win.webContents.on('did-finish-load', async () => {
    await new Promise(r => setTimeout(r, 1200));
    const info = await win.webContents.executeJavaScript(`(() => ({
      apiType: typeof window.familyBankApi,
      apiKeys: window.familyBankApi ? Object.keys(window.familyBankApi).length : 0,
      versionText: document.getElementById('version') ? document.getElementById('version').textContent : 'NO_EL',
      identityText: document.getElementById('identity') ? document.getElementById('identity').textContent : 'NO_EL',
      navText: document.getElementById('nav') ? document.getElementById('nav').innerText : 'NO_EL',
      activePage: (document.querySelector('.page.active') || {}).id || 'NONE',
      bodyVisible: document.body.innerText.slice(0, 300),
    }))()`);
    console.log('[INFO]', JSON.stringify(info, null, 2));
    db.close();
    app.quit();
  });

  win.loadFile(path.join(__dirname, '../src/renderer/index.html'));
});
