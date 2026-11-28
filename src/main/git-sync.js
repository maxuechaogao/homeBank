/**
 * Git 数据同步与一致性控制（批次 4）
 * 形态约束来自本体 rule_git_sqlite_persistence / rule_device_exclusivity /
 * rule_conflict_auto_refresh / rule_interruption_refresh_restart
 * Git 作为"服务端"传递 SQLite 数据文件，无云端服务端。
 */
const { execFileSync } = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs');
const onto = require('../shared/ontology');
const dbmod = require('./database');

const PROJECT_ROOT = path.resolve(__dirname, '../..');
const DB_PATH = dbmod.DB_PATH;

function git(args) {
  return execFileSync('git', args, { cwd: PROJECT_ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

function isGitRepo() {
  try { git(['rev-parse', '--is-inside-work-tree']); return true; } catch { return false; }
}

function hasRemote() {
  try { return !!git(['remote']).trim(); } catch { return false; }
}

/** 提交本地数据变更（无服务端，Git 作为传递通道） */
function commitData(message) {
  if (!isGitRepo()) return { committed: false, reason: 'no_git_repo' };
  assertRule(ruleGit());
  const rel = path.relative(PROJECT_ROOT, DB_PATH).replace(/\\/g, '/');
  git(['add', '--', rel]);
  try {
    git(['commit', '-m', message, '--', rel]);
    return { committed: true };
  } catch (e) {
    if (String(e.stdout || '').includes('nothing to commit')) return { committed: false, reason: 'no_changes' };
    throw e;
  }
}

function ruleGit() { return onto.R.rule_git_sqlite_persistence; }
function assertRule(ruleId) { onto.assertId('rule', ruleId); }

/** 拉取远端：conflict 时按 rule_conflict_auto_refresh 自动刷新 */
function pull() {
  if (!isGitRepo() || !hasRemote()) return { pulled: false, reason: 'no_remote' };
  onto.assertId('rule', onto.R.rule_conflict_auto_refresh);
  try {
    git(['pull', '--ff-only']);
    return { pulled: true };
  } catch (e) {
    return { pulled: false, conflict: true, message: String(e.stderr || e.message) };
  }
}

/** 推送到远端；失败按 rule_interruption_refresh_restart 处理 */
function push() {
  if (!isGitRepo() || !hasRemote()) return { pushed: false, reason: 'no_remote' };
  onto.assertId('rule', onto.R.rule_interruption_refresh_restart);
  try {
    git(['push']);
    return { pushed: true };
  } catch (e) {
    return { pushed: false, interrupted: true, message: String(e.stderr || e.message) };
  }
}

/** 设备互斥：rule_device_exclusivity —— 两端不允许同时操作同一账户 */
const LOCK_FILE = path.join(dbmod.DATA_DIR, '.device.lock');
function acquireLock(deviceId, accountLoginName) {
  onto.assertId('rule', onto.R.rule_device_exclusivity);
  if (fs.existsSync(LOCK_FILE)) {
    const cur = JSON.parse(fs.readFileSync(LOCK_FILE, 'utf8'));
    const stale = Date.now() - new Date(cur.acquired_at).getTime() > 5 * 60 * 1000;
    if (!stale) {
      return { acquired: false, holder: cur.device_id, account: cur.account_login_name };
    }
  }
  fs.writeFileSync(LOCK_FILE, JSON.stringify({
    device_id: deviceId,
    account_login_name: accountLoginName,
    acquired_at: new Date().toISOString(),
  }), 'utf8');
  return { acquired: true };
}
function releaseLock(deviceId) {
  if (!fs.existsSync(LOCK_FILE)) return;
  const cur = JSON.parse(fs.readFileSync(LOCK_FILE, 'utf8'));
  if (cur.device_id === deviceId) fs.unlinkSync(LOCK_FILE);
}

module.exports = { isGitRepo, hasRemote, commitData, pull, push, acquireLock, releaseLock, PROJECT_ROOT };
