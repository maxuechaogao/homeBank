/**
 * Electron 主进程入口
 */
const { app, BrowserWindow } = require('electron');
const path = require('node:path');
const dbmod = require('./database');
const ipc = require('./ipc');
const sync = require('./git-sync');

let db = null;

function createWindow() {
  const win = new BrowserWindow({
    width: 1280,
    height: 800,
    webPreferences: {
      preload: path.join(__dirname, '../preload/preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      // preload 需 require 本体加载器（依赖 js-yaml），沙箱模式下无法加载 node_modules
      sandbox: false,
    },
  });
  win.loadFile(path.join(__dirname, '../renderer/index.html'));
}

app.whenReady().then(() => {
  db = dbmod.openDatabase();
  dbmod.initialize(db);
  ipc.register(db);
  // 启动时按 Git 同步（无服务端，Git 作为传递通道）
  sync.pull();
  createWindow();

  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
