/**
 * Electron 主进程入口
 */
const { app, BrowserWindow } = require('electron');
const path = require('node:path');
const dbmod = require('./database');
const ipc = require('./ipc');
const sync = require('./git-sync');
const svc = require('./services');

let db = null;
let autoSettleTimer = null;

// 周期到期自动结算：按存款日期起算，无需人工点击（rule_yield_cycle_auto_settlement）
function runAutoSettle() {
  try {
    const settled = svc.autoSettleDueCycles();
    if (settled.length) {
      sync.commitData(`settle_yield_cycle: auto ${settled.length} cycle(s) at ${new Date().toISOString()}`);
      // 通知已打开的页面刷新（收益/本金已变动），通道名取本体 event_id
      for (const win of BrowserWindow.getAllWindows()) {
        win.webContents.send('yield_settlement_completed_event', { count: settled.length });
      }
    }
  } catch (e) {
    console.error('[autoSettle] 失败:', e.message);
  }
}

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
  // 拉取最新数据后立即补算离线期间已到期的周期
  runAutoSettle();
  // 每秒检查一次周期是否到期（前端余额也按秒跳动）
  autoSettleTimer = setInterval(runAutoSettle, 1000);
  createWindow();

  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});

app.on('window-all-closed', () => {
  if (autoSettleTimer) clearInterval(autoSettleTimer);
  if (process.platform !== 'darwin') app.quit();
});
