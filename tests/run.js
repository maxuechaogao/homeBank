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

// 4. 存款/取款/支出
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
t('record_expense 记录支出减少总额', () => {
  S.record_expense({ expense_record_owner_account: '张三', expense_record_amount: 50 });
  const acct = db.prepare('SELECT account_principal_total FROM account WHERE account_login_name = ?').get('张三');
  assert.equal(acct.account_principal_total, 850);
});

// 5. 收益预估（完整周期、复利）
t('estimate_yield 只计完整周期', () => {
  const r = S.estimate_yield({ account_login_name: '张三', yield_estimation_target_days: 7 });
  // 默认周期 3 天 → floor(7/3)=2
  assert.equal(r.yield_estimation_result_cycle_count, 2);
  // 本金 850, 10% 两期复利: 85 + 93.5 = 178.5
  assert.equal(r.yield_estimation_result_extra_amount, 178.5);
});
t('estimate_yield 天数范围校验', () => {
  assert.throws(() => S.estimate_yield({ account_login_name: '张三', yield_estimation_target_days: 0 }), /目标天数/);
  assert.throws(() => S.estimate_yield({ account_login_name: '张三', yield_estimation_target_days: 100000000 }), /目标天数/);
});

// 6. 周期结算与复利滚入
t('settle_yield_cycle 结算并滚入本金', () => {
  const before = db.prepare('SELECT account_principal_total FROM account WHERE account_login_name = ?').get('张三').account_principal_total;
  const r = S.settle_yield_cycle({ yield_configuration_id: 'yield_configuration_global', account_login_name: '张三' });
  const expected = before * 0.1;
  assert.equal(Math.round(r.yield_settlement_record_amount * 100000) / 100000, Math.round(expected * 100000) / 100000);
  const after = db.prepare('SELECT account_principal_total, account_yield_accrued_total FROM account WHERE account_login_name = ?').get('张三');
  assert.equal(Math.round(after.account_principal_total * 100000) / 100000, Math.round((before + expected) * 100000) / 100000);
  assert.equal(Math.round(after.account_yield_accrued_total * 100000) / 100000, Math.round(expected * 100000) / 100000);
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

console.log(`\n${pass} 项通过`);
db.close();
fs.unlinkSync(TEST_DB);
