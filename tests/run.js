/**
 * 端到端测试：全部使用本体 field_id / action_id / rule_id
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const onto = require('../src/shared/ontology');
const dbmod = require('../src/main/database');
const auth = require('../src/main/auth');
const svc = require('../src/main/services');

// 用测试专用数据库，避免污染正式数据
const TEST_DB = path.join(dbmod.DATA_DIR, 'test-family-bank.db');
if (fs.existsSync(TEST_DB)) fs.unlinkSync(TEST_DB);
const { DatabaseSync } = require('node:sqlite');
const db = new DatabaseSync(TEST_DB);
db.exec('PRAGMA foreign_keys = ON;');
dbmod.initialize(db);
svc.init(db);

const S = svc.services;
let pass = 0;
function t(name, fn) { try { fn(); console.log(' PASS', name); pass++; } catch (e) { console.error(' FAIL', name, '-', e.message); process.exitCode = 1; } }

// 1. 开户
t('open_account 开户成功', () => {
  const r = S.open_account({ account_login_name: '张三', account_password: 'pw123' });
  assert.equal(r.account_login_name, '张三');
});
t('open_account 重名被拒 rule_login_name_unique', () => {
  assert.throws(() => S.open_account({ account_login_name: '张三', account_password: 'x' }), /重名/);
});

// 2. 登录与会话凭证
let personalSession;
t('login_personal 签发 session_credential_token', () => {
  personalSession = S.login_personal({ account_login_name: '张三', account_password: 'pw123' });
  assert.ok(personalSession.session_credential_token);
  assert.equal(personalSession.session_credential_owner_role, onto.ROLE.role_personal_account_holder);
});
t('login_personal 密码错误被拒', () => {
  assert.throws(() => S.login_personal({ account_login_name: '张三', account_password: 'bad' }), /账号或密码错误/);
});

// 3. 权限矩阵
t('权限：个人在 Web 不可存款 (deny)', () => {
  const d = auth.authorize(personalSession.session_credential_token, onto.CTX.access_context_personal_web, onto.A.deposit_fund);
  assert.equal(d.allowed, false);
});
t('权限：个人在电视端不可存款 (deny)', () => {
  const d = auth.authorize(personalSession.session_credential_token, onto.CTX.access_context_personal_tv, onto.A.deposit_fund);
  assert.equal(d.allowed, false);
});
t('权限：管理员在 Web 可办理存款', () => {
  const adminSession = S.login_administrator({ administrator_credential_password: '000000' });
  const d = auth.authorize(adminSession.session_credential_token, onto.CTX.access_context_admin_web, onto.A.deposit_fund);
  assert.equal(d.allowed, true);
});
t('权限：个人不可修改收益配置 (deny)', () => {
  const d = auth.authorize(personalSession.session_credential_token, onto.CTX.access_context_personal_web, onto.A.update_yield_configuration);
  assert.equal(d.allowed, false);
});
t('权限：管理员不可在电视端查看账户 (deny)', () => {
  const adminSession = S.login_administrator({ administrator_credential_password: '000000' });
  const d = auth.authorize(adminSession.session_credential_token, onto.CTX.access_context_personal_tv, onto.A.view_account_activity);
  assert.equal(d.allowed, false);
});

// 4. 存款/取款
t('deposit_fund 存款并起算周期', () => {
  const r = S.deposit_fund({ deposit_record_owner_account: '张三', deposit_record_amount: 1000 });
  assert.ok(r.deposit_record_id);
  const acct = db.prepare('SELECT account_principal_total FROM account WHERE account_login_name = ?').get('张三');
  assert.equal(acct.account_principal_total, 1000);
});
t('deposit_fund 金额必须 >0', () => {
  assert.throws(() => S.deposit_fund({ deposit_record_owner_account: '张三', deposit_record_amount: 0 }), /必须 > 0/);
});
t('withdraw_fund 取款超额被拒', () => {
  assert.throws(() => S.withdraw_fund({ withdrawal_record_owner_account: '张三', withdrawal_record_amount: 9999 }), /超出/);
});
t('withdraw_fund 取款成功', () => {
  S.withdraw_fund({ withdrawal_record_owner_account: '张三', withdrawal_record_amount: 100 });
  const acct = db.prepare('SELECT account_principal_total FROM account WHERE account_login_name = ?').get('张三');
  assert.equal(acct.account_principal_total, 900);
});
t('本体 v1.4.0 已移除 record_expense 动作与 expense_record 对象', () => {
  assert.equal(onto.sets.action.has('record_expense'), false);
  assert.equal(S.record_expense, undefined);
  assert.equal(db.prepare(`SELECT name FROM sqlite_master WHERE type='table' AND name='expense_record'`).get(), undefined);
});
t('view_account_activity 收支明细只含存款/取款/收益结算三类', () => {
  const v = S.view_account_activity({ account_login_name: '张三' });
  assert.ok(Array.isArray(v.deposit_record));
  assert.ok(Array.isArray(v.withdrawal_record));
  assert.ok(Array.isArray(v.yield_settlement_record));
  assert.equal(v.expense_record, undefined);
});

// 5. 收益预估（完整周期、复利）
t('estimate_yield 只计完整周期', () => {
  const r = S.estimate_yield({ account_login_name: '张三', yield_estimation_target_days: 7 });
  // 默认周期 3 天 → floor(7/3)=2
  assert.equal(r.yield_estimation_result_cycle_count, 2);
  // 本金 900, 10% 两期复利: 90 + 99 = 189
  assert.equal(r.yield_estimation_result_extra_amount, 189);
});
t('estimate_yield 天数范围校验', () => {
  assert.throws(() => S.estimate_yield({ account_login_name: '张三', yield_estimation_target_days: 0 }), /目标天数/);
  assert.throws(() => S.estimate_yield({ account_login_name: '张三', yield_estimation_target_days: 100000000 }), /目标天数/);
});

// 6. 周期结算与复利滚入（按存款日期到期后才能结算）
t('settle_yield_cycle 未到期被拒 rule_yield_cycle_auto_settlement', () => {
  assert.throws(() => S.settle_yield_cycle({ yield_configuration_id: 'yield_configuration_global', account_login_name: '张三' }), /未到期/);
});
t('settle_yield_cycle 到期后结算并滚入本金', () => {
  // 把周期起点回拨到过去，模拟按存款日期已到期
  const past = new Date(Date.now() - 4 * 24 * 60 * 60 * 1000).toISOString();
  db.exec(`UPDATE yield_cycle SET yield_cycle_started_at = ? WHERE yield_cycle_owner_account = '张三' AND yield_cycle_state = 'yield_cycle_state_in_progress'`, [past]);
  const before = db.prepare('SELECT account_principal_total FROM account WHERE account_login_name = ?').get('张三').account_principal_total;
  const r = S.settle_yield_cycle({ yield_configuration_id: 'yield_configuration_global', account_login_name: '张三' });
  const expected = before * 0.1;
  assert.equal(Math.round(r.yield_settlement_record_amount * 100000) / 100000, Math.round(expected * 100000) / 100000);
  const after = db.prepare('SELECT account_principal_total, account_yield_accrued_total FROM account WHERE account_login_name = ?').get('张三');
  assert.equal(Math.round(after.account_principal_total * 100000) / 100000, Math.round((before + expected) * 100000) / 100000);
  assert.equal(Math.round(after.account_yield_accrued_total * 100000) / 100000, Math.round(expected * 100000) / 100000);
});

// 6b. 自动结算调度：离线期间跨多个周期按存款日期连续补算
t('autoSettleDueCycles 离线跨 3 个周期自动补算并滚入本金', () => {
  S.open_account({ account_login_name: '自动结算测试', account_password: 'pw' });
  S.deposit_fund({ deposit_record_owner_account: '自动结算测试', deposit_record_amount: 100 });
  // 起点回拨 10 天前（周期 3 天 → 应补算 3 个周期）
  const past = new Date(Date.now() - 10 * 24 * 60 * 60 * 1000).toISOString();
  db.exec(`UPDATE yield_cycle SET yield_cycle_started_at = ? WHERE yield_cycle_owner_account = '自动结算测试' AND yield_cycle_state = 'yield_cycle_state_in_progress'`, [past]);
  const settled = svc.autoSettleDueCycles();
  const mine = settled.filter(r => r.yield_settlement_record_owner_account === '自动结算测试');
  assert.equal(mine.length, 3, `应补算 3 个周期，实际 ${mine.length}`);
  // 100 → 110 → 121 → 133.1，累计收益 33.1
  const acct = db.prepare('SELECT account_principal_total, account_yield_accrued_total FROM account WHERE account_login_name = ?').get('自动结算测试');
  assert.equal(Math.round(acct.account_principal_total * 100000) / 100000, 133.1);
  assert.equal(Math.round(acct.account_yield_accrued_total * 100000) / 100000, 33.1);
  // 补算后当前周期起点应已追到最近一个到期时刻，不再重复结算
  const again = svc.autoSettleDueCycles().filter(r => r.yield_settlement_record_owner_account === '自动结算测试');
  assert.equal(again.length, 0, '不应重复结算');
});

// 7. 管理员管理个人数据
t('administrator 修改个人本金/收益并查看', () => {
  S.login_administrator({ administrator_credential_password: '000000' });
  S.modify_account_principal_total({ account_login_name: '张三', account_principal_total: 2000 });
  S.modify_account_yield({ account_login_name: '张三', account_yield_accrued_total: 10 });
  const all = S.view_all_account_data({ account_login_name: '张三' });
  assert.equal(all.account.account_principal_total, 2000);
  assert.equal(all.account.account_yield_accrued_total, 10);
});

// 8. 管理密码 10 次失败重置
t('管理员密码连续 10 次失败重置为 000000', () => {
  // 先设置一个已知密码
  db.exec(`UPDATE administrator_credential SET administrator_credential_password = ?, administrator_credential_failed_attempt_count = 0
    WHERE administrator_credential_id = 'administrator_credential_global'`, [dbmod.hashPassword('secret')]);
  for (let i = 0; i < 10; i++) {
    try { S.login_administrator({ administrator_credential_password: 'wrong' }); } catch (e) { /* expected */ }
  }
  const ok = S.login_administrator({ administrator_credential_password: '000000' });
  assert.ok(ok.session_credential_token);
});

// 9. 账户变动展示精度与实时跳动
t('view_account_activity 5 位小数展示', () => {
  const v = S.view_account_activity({ account_login_name: '张三' });
  assert.ok(v.account_display_amount >= 0);
  assert.ok(v.account_cycle_progress >= 0 && v.account_cycle_progress <= 1);
  const decimals = String(v.account_display_amount).split('.')[1] || '';
  assert.ok(decimals.length <= 5);
});

// 10. 当前生效配置只读查看
t('view_yield_configuration 返回当前生效配置', () => {
  const cfg = S.view_yield_configuration();
  assert.equal(cfg.yield_configuration_id, 'yield_configuration_global');
  assert.ok(cfg.yield_configuration_cycle_days >= 1);
  assert.ok(cfg.yield_configuration_rate_percent > 0);
  assert.ok(cfg.yield_configuration_updated_at);
});
t('权限：个人 Web/电视端可只读查看配置，管理员 Web 亦可', () => {
  assert.equal(auth.authorize(personalSession.session_credential_token, onto.CTX.access_context_personal_web, onto.A.view_yield_configuration).allowed, true);
  assert.equal(auth.authorize(personalSession.session_credential_token, onto.CTX.access_context_personal_tv, onto.A.view_yield_configuration).allowed, true);
  const adminSession = S.login_administrator({ administrator_credential_password: '000000' });
  assert.equal(auth.authorize(adminSession.session_credential_token, onto.CTX.access_context_admin_web, onto.A.view_yield_configuration).allowed, true);
});

// 11. 存取款备注
t('存取款备注持久化并出现在收支明细', () => {
  const dep = S.deposit_fund({ deposit_record_owner_account: '张三', deposit_record_amount: 1, deposit_record_remark: '  春节红包  ' });
  assert.equal(dep.deposit_record_remark, '春节红包');
  const wd = S.withdraw_fund({ withdrawal_record_owner_account: '张三', withdrawal_record_amount: 1, withdrawal_record_remark: '买零食' });
  assert.equal(wd.withdrawal_record_remark, '买零食');
  const v = S.view_account_activity({ account_login_name: '张三' });
  assert.ok(v.deposit_record.some(r => r.deposit_record_remark === '春节红包'));
  assert.ok(v.withdrawal_record.some(r => r.withdrawal_record_remark === '买零食'));
});
t('备注超过 200 字被拒 rule_transaction_remark_optional', () => {
  assert.throws(() => S.deposit_fund({
    deposit_record_owner_account: '张三', deposit_record_amount: 1, deposit_record_remark: 'x'.repeat(201),
  }), /备注不得超过 200 字/);
});

// 12. 旧库迁移与前端页面结构
t('旧库自动补齐本体新增的备注列', () => {
  const legacyPath = path.join(dbmod.DATA_DIR, 'legacy-family-bank.db');
  if (fs.existsSync(legacyPath)) fs.unlinkSync(legacyPath);
  const legacy = new DatabaseSync(legacyPath);
  legacy.exec(`CREATE TABLE deposit_record (
    deposit_record_id TEXT PRIMARY KEY, deposit_record_amount NUMERIC,
    deposit_record_created_at TEXT, deposit_record_owner_account TEXT)`);
  dbmod.initialize(legacy);
  const cols = legacy.prepare('PRAGMA table_info(deposit_record)').all().map(r => r.name);
  assert.ok(cols.includes('deposit_record_remark'));
  legacy.close();
  fs.unlinkSync(legacyPath);
});
t('收益预估与配置同页，个人端无配置入口', () => {
  const html = fs.readFileSync(path.join(__dirname, '../src/renderer/index.html'), 'utf8');
  const js = fs.readFileSync(path.join(__dirname, '../src/renderer/renderer.js'), 'utf8');
  assert.ok(html.includes('id="page-estimate_yield"') && html.includes('id="yield_config_card"'));
  assert.equal(html.includes('id="page-update_yield_configuration"'), false);
  assert.ok(/personal:\s*\[[^\]]*'estimate_yield'/.test(js));
  assert.equal(/personal:\s*\[[^\]]*'update_yield_configuration'/.test(js), false);
});

console.log(`\n${pass} 项通过`);
db.close();
fs.unlinkSync(TEST_DB);
