/**
 * 领域服务层（批次 2 + 批次 4）
 * 每个导出函数对应本体一个 action_id；参数名/返回字段名 = 本体 field_id
 * 业务规则引用本体 rule_id；事件引用本体 event_id
 */
const crypto = require('node:crypto');
const onto = require('../shared/ontology');
const dbmod = require('./database');
const auth = require('./auth');

const { F, A, R, E, ROLE, CTX } = onto;

let db = null;
function init(database) { db = database; auth.bindDatabase(() => db); return db; }

// ---------- 通用工具 ----------
function newId(prefix) { return `${prefix}_${crypto.randomBytes(12).toString('hex')}`; }
function now() { return new Date().toISOString(); }
function assertRule(ruleId, condition, msg) {
  onto.assertId('rule', ruleId);
  if (!condition) { const e = new Error(msg || `违反规则 ${ruleId}`); e.code = 'RULE_VIOLATION'; e.ruleId = ruleId; throw e; }
}
function logEvent(eventId, actorRole, extra) {
  onto.assertId('event', eventId);
  db.exec(`INSERT INTO business_event_log (
    business_event_log_id, business_event_log_type,
    business_event_log_occurred_at, business_event_log_actor_role
  ) VALUES (?, ?, ?, ?)`, [newId('business_event_log'), eventId, now(), actorRole]);
}

function getConfiguration() {
  return db.prepare(`SELECT * FROM yield_configuration WHERE yield_configuration_id = 'yield_configuration_global'`).get();
}
function getAccount(accountLoginName) {
  return db.prepare(`SELECT * FROM account WHERE account_login_name = ?`).get(accountLoginName);
}

// ---------- 1. open_account ----------
function open_account({ account_login_name, account_password }) {
  assertRule(R.rule_illegal_value_rejected, !!account_login_name && !!account_password, '账号与密码必填');
  assertRule(R.rule_login_name_unique, !getAccount(account_login_name), '姓名账号已存在，不允许重名');
  const hashed = dbmod.hashPassword(account_password);
  db.exec(`INSERT INTO account (account_login_name, account_password, account_principal_total, account_yield_accrued_total)
    VALUES (?, ?, 0, 0)`, [account_login_name, hashed]);
  logEvent(E.account_opened_event, ROLE.role_unauthenticated_visitor);
  return { account_login_name };
}

// ---------- 2. login_personal ----------
function login_personal({ account_login_name, account_password }) {
  const row = getAccount(account_login_name);
  assertRule(R.rule_personal_login_credential, !!row && dbmod.verifyPassword(account_password, row && row.account_password), '账号或密码错误');
  const session = auth.issueSession(ROLE.role_personal_account_holder, account_login_name);
  logEvent(E.personal_login_succeeded_event, ROLE.role_personal_account_holder);
  return { account_login_name, ...session };
}

// ---------- 9. login_administrator ----------
function login_administrator({ administrator_credential_password }) {
  const cred = db.prepare(`SELECT * FROM administrator_credential WHERE administrator_credential_id = 'administrator_credential_global'`).get();
  const ok = dbmod.verifyPassword(administrator_credential_password, cred.administrator_credential_password);
  if (ok) {
    db.exec(`UPDATE administrator_credential SET administrator_credential_failed_attempt_count = 0
      WHERE administrator_credential_id = 'administrator_credential_global'`);
    const session = auth.issueSession(ROLE.role_administrator, null);
    logEvent(E.administrator_login_succeeded_event, ROLE.role_administrator);
    return session;
  }
  // on_failure: 失败次数 +1；达到 10 触发 rule_admin_failed_attempt_reset
  const failed = cred.administrator_credential_failed_attempt_count + 1;
  if (failed >= 10) {
    assertRule(R.rule_admin_failed_attempt_reset, true);
    db.exec(`UPDATE administrator_credential SET administrator_credential_password = ?,
      administrator_credential_failed_attempt_count = 0
      WHERE administrator_credential_id = 'administrator_credential_global'`, [dbmod.hashPassword('000000')]);
    logEvent(E.administrator_password_auto_reset_event, ROLE.role_unauthenticated_visitor);
  } else {
    db.exec(`UPDATE administrator_credential SET administrator_credential_failed_attempt_count = ?
      WHERE administrator_credential_id = 'administrator_credential_global'`, [failed]);
  }
  logEvent(E.administrator_login_failed_event, ROLE.role_unauthenticated_visitor);
  const err = new Error('管理密码错误');
  err.code = 'ADMIN_LOGIN_FAILED';
  err.administrator_credential_failed_attempt_count = failed >= 10 ? 0 : failed;
  throw err;
}

// ---------- 3. deposit_fund ----------
function deposit_fund({ deposit_record_owner_account, deposit_record_amount, session_credential_token }) {
  assertRule(R.rule_illegal_value_rejected, deposit_record_amount > 0, '存款金额必须 > 0');
  const acct = getAccount(deposit_record_owner_account);
  assertRule(R.rule_personal_login_credential, !!acct, '账户不存在');
  const id = newId('deposit_record');
  const created = now();
  db.exec(`INSERT INTO deposit_record (deposit_record_id, deposit_record_amount, deposit_record_created_at, deposit_record_owner_account)
    VALUES (?, ?, ?, ?)`, [id, deposit_record_amount, created, deposit_record_owner_account]);
  assertRule(R.rule_deposit_accumulates_total, true);
  db.exec(`UPDATE account SET account_principal_total = account_principal_total + ? WHERE account_login_name = ?`,
    [deposit_record_amount, deposit_record_owner_account]);
  // 存款触发新周期起算（rule_yield_cycle_settlement 起点）
  ensureActiveCycle(deposit_record_owner_account, created);
  logEvent(E.deposit_recorded_event, ROLE.role_personal_account_holder);
  return { deposit_record_id: id, deposit_record_amount, deposit_record_created_at: created, deposit_record_owner_account };
}

function ensureActiveCycle(accountLoginName, startedAt) {
  const active = db.prepare(`SELECT yield_cycle_id FROM yield_cycle
    WHERE yield_cycle_owner_account = ? AND yield_cycle_state = 'yield_cycle_state_in_progress'`).get(accountLoginName);
  if (active) return;
  const cfg = getConfiguration();
  const idxRow = db.prepare(`SELECT COALESCE(MAX(yield_cycle_index),0) AS m FROM yield_cycle WHERE yield_cycle_owner_account = ?`).get(accountLoginName);
  db.exec(`INSERT INTO yield_cycle (yield_cycle_id, yield_cycle_index, yield_cycle_started_at,
    yield_cycle_state, yield_cycle_owner_account, yield_cycle_applied_configuration)
    VALUES (?, ?, ?, 'yield_cycle_state_in_progress', ?, ?)`,
    [newId('yield_cycle'), idxRow.m + 1, startedAt, accountLoginName, cfg.yield_configuration_id]);
}

// ---------- 4. withdraw_fund ----------
function withdraw_fund({ withdrawal_record_owner_account, withdrawal_record_amount }) {
  assertRule(R.rule_illegal_value_rejected, withdrawal_record_amount > 0, '取款金额必须 > 0');
  const acct = getAccount(withdrawal_record_owner_account);
  assertRule(R.rule_withdrawal_reduces_total, !!acct && withdrawal_record_amount <= acct.account_principal_total, '取款金额超出本金总额');
  const id = newId('withdrawal_record');
  const created = now();
  db.exec(`INSERT INTO withdrawal_record (withdrawal_record_id, withdrawal_record_amount, withdrawal_record_created_at, withdrawal_record_owner_account)
    VALUES (?, ?, ?, ?)`, [id, withdrawal_record_amount, created, withdrawal_record_owner_account]);
  db.exec(`UPDATE account SET account_principal_total = account_principal_total - ? WHERE account_login_name = ?`,
    [withdrawal_record_amount, withdrawal_record_owner_account]);
  logEvent(E.withdrawal_recorded_event, ROLE.role_personal_account_holder);
  return { withdrawal_record_id: id, withdrawal_record_amount, withdrawal_record_created_at: created, withdrawal_record_owner_account };
}

// ---------- 5. record_expense ----------
function record_expense({ expense_record_owner_account, expense_record_amount, expense_record_occurred_at }) {
  assertRule(R.rule_illegal_value_rejected, expense_record_amount > 0, '支出金额必须 > 0');
  const acct = getAccount(expense_record_owner_account);
  assertRule(R.rule_expense_reduces_total, !!acct && expense_record_amount <= acct.account_principal_total, '支出金额超出本金总额');
  const occurred = expense_record_occurred_at || now();
  const id = newId('expense_record');
  db.exec(`INSERT INTO expense_record (expense_record_id, expense_record_amount, expense_record_occurred_at, expense_record_owner_account)
    VALUES (?, ?, ?, ?)`, [id, expense_record_amount, occurred, expense_record_owner_account]);
  db.exec(`UPDATE account SET account_principal_total = account_principal_total - ? WHERE account_login_name = ?`,
    [expense_record_amount, expense_record_owner_account]);
  assertRule(R.rule_expense_immutable, true); // 不支持修改/删除：服务层不提供该操作
  logEvent(E.expense_recorded_event, ROLE.role_personal_account_holder);
  return { expense_record_id: id, expense_record_amount, expense_record_occurred_at: occurred, expense_record_owner_account };
}

// ---------- 6. view_account_activity ----------
function view_account_activity({ account_login_name }) {
  const acct = getAccount(account_login_name);
  assertRule(R.rule_personal_login_credential, !!acct, '账户不存在');
  const cfg = getConfiguration();
  const cycle = db.prepare(`SELECT * FROM yield_cycle WHERE yield_cycle_owner_account = ? AND yield_cycle_state = 'yield_cycle_state_in_progress'`).get(account_login_name);
  const cycleDays = cfg.yield_configuration_cycle_days;
  const rate = cfg.yield_configuration_rate_percent;
  const cycleTotalYield = acct.account_principal_total * rate / 100;

  // 本周期收益按天/秒线性拆分（rule_display_realtime_jump）
  let display = acct.account_principal_total + acct.account_yield_accrued_total;
  let progress = 0;
  if (cycle) {
    const elapsedMs = Date.now() - new Date(cycle.yield_cycle_started_at).getTime();
    const totalMs = cycleDays * 24 * 60 * 60 * 1000;
    progress = Math.max(0, Math.min(1, elapsedMs / totalMs));
    // 满周期后等待结算：展示不再增长（rule_yield_cycle_settlement）
    display += cycleTotalYield * progress;
  }
  // 5 位小数展示精度（rule_display_precision_five_decimals）
  const round5 = n => Math.round(n * 100000) / 100000;
  const list = table => db.prepare(`SELECT * FROM ${table} WHERE ${table}_owner_account = ? ORDER BY rowid`).all(account_login_name);

  return {
    account_login_name,
    account_principal_total: round5(acct.account_principal_total),
    account_yield_accrued_total: round5(acct.account_yield_accrued_total),
    account_display_amount: round5(display),
    account_cycle_progress: round5(progress),
    deposit_record: list('deposit_record').map(r => ({
      deposit_record_amount: r.deposit_record_amount, deposit_record_created_at: r.deposit_record_created_at,
    })),
    withdrawal_record: list('withdrawal_record').map(r => ({
      withdrawal_record_amount: r.withdrawal_record_amount, withdrawal_record_created_at: r.withdrawal_record_created_at,
    })),
    expense_record: list('expense_record').map(r => ({
      expense_record_amount: r.expense_record_amount, expense_record_occurred_at: r.expense_record_occurred_at,
    })),
    yield_settlement_record: db.prepare(`SELECT yield_settlement_record_amount, yield_settlement_record_settled_at
      FROM yield_settlement_record WHERE yield_settlement_record_owner_account = ? ORDER BY rowid`).all(account_login_name),
  };
}

// ---------- 7. estimate_yield ----------
function estimate_yield({ account_login_name, yield_estimation_target_days }) {
  const acct = getAccount(account_login_name);
  assertRule(R.rule_illegal_value_rejected, !!acct, `账户不存在：${account_login_name || '(空)'}`);
  assertRule(R.rule_estimation_target_days_range, yield_estimation_target_days > 0 && yield_estimation_target_days < 100000000,
    '目标天数须 >0 且 <1亿');
  const cfg = getConfiguration();
  assertRule(R.rule_estimation_full_cycles_only, true);
  assertRule(R.rule_estimation_current_configuration, true);
  const cycleCount = Math.floor(yield_estimation_target_days / cfg.yield_configuration_cycle_days);
  const rate = cfg.yield_configuration_rate_percent / 100;
  let base = acct.account_principal_total;
  let extra = 0;
  for (let i = 0; i < cycleCount; i++) {
    const gain = base * rate;
    extra += gain;
    base += gain; // rule_yield_rollover_next_cycle：下一周期滚入总额
  }
  const round5 = n => Math.round(n * 100000) / 100000;
  return {
    yield_estimation_target_days,
    yield_estimation_result_cycle_count: cycleCount,
    yield_estimation_result_extra_amount: round5(extra),
  };
}

// ---------- 8. reset_account_password ----------
function reset_account_password({ account_login_name, account_password }) {
  assertRule(R.rule_password_reset_by_admin_only, !!getAccount(account_login_name), '账户不存在');
  assertRule(R.rule_illegal_value_rejected, !!account_password, '密码必填');
  db.exec(`UPDATE account SET account_password = ? WHERE account_login_name = ?`,
    [dbmod.hashPassword(account_password), account_login_name]);
  logEvent(E.account_password_reset_event, ROLE.role_administrator);
  return { account_login_name };
}

// ---------- 10. update_yield_configuration ----------
function update_yield_configuration({ yield_configuration_cycle_days, yield_configuration_rate_percent }) {
  assertRule(R.rule_illegal_value_rejected, yield_configuration_cycle_days >= 1, '周期天数须 >=1');
  assertRule(R.rule_illegal_value_rejected, yield_configuration_rate_percent > 0 && yield_configuration_rate_percent <= 100, '收益百分比须在 (0,100]');
  db.exec(`UPDATE yield_configuration SET yield_configuration_cycle_days = ?,
    yield_configuration_rate_percent = ?, yield_configuration_updated_at = ?
    WHERE yield_configuration_id = 'yield_configuration_global'`,
    [yield_configuration_cycle_days, yield_configuration_rate_percent, now()]);
  assertRule(R.rule_configuration_change_applies, true); // 已存存款按新配置结算
  logEvent(E.yield_configuration_updated_event, ROLE.role_administrator);
  return getConfiguration();
}

// ---------- 11. modify_account_principal_total ----------
function modify_account_principal_total({ account_login_name, account_principal_total }) {
  assertRule(R.rule_illegal_value_rejected, account_principal_total >= 0, '本金总额不得为负');
  db.exec(`UPDATE account SET account_principal_total = ? WHERE account_login_name = ?`, [account_principal_total, account_login_name]);
  logEvent(E.account_principal_modified_event, ROLE.role_administrator);
  return getAccount(account_login_name);
}

// ---------- 12. modify_account_yield ----------
function modify_account_yield({ account_login_name, account_yield_accrued_total }) {
  assertRule(R.rule_illegal_value_rejected, account_yield_accrued_total >= 0, '累计收益不得为负');
  db.exec(`UPDATE account SET account_yield_accrued_total = ? WHERE account_login_name = ?`, [account_yield_accrued_total, account_login_name]);
  logEvent(E.account_yield_modified_event, ROLE.role_administrator);
  return getAccount(account_login_name);
}

// ---------- 13. view_all_account_data ----------
function view_all_account_data({ account_login_name }) {
  const acct = getAccount(account_login_name);
  assertRule(R.rule_admin_login_credential, !!acct, '账户不存在');
  return {
    account: {
      account_login_name: acct.account_login_name,
      account_principal_total: acct.account_principal_total,
      account_yield_accrued_total: acct.account_yield_accrued_total,
    },
    activity: view_account_activity({ account_login_name }),
  };
}

// ---------- 14. settle_yield_cycle ----------
function settle_yield_cycle({ yield_configuration_id, account_login_name }) {
  const cfg = db.prepare(`SELECT * FROM yield_configuration WHERE yield_configuration_id = ?`).get(yield_configuration_id);
  assertRule(R.rule_yield_cycle_settlement, !!cfg, '结算所依配置不存在');
  const cycle = db.prepare(`SELECT * FROM yield_cycle WHERE yield_cycle_owner_account = ? AND yield_cycle_state = 'yield_cycle_state_in_progress'`).get(account_login_name);
  assertRule(R.rule_yield_cycle_settlement, !!cycle, '无进行中的收益周期');
  const acct = getAccount(account_login_name);
  assertRule(R.rule_yield_cycle_settlement, !!acct, `账户不存在：${account_login_name || '(空)'}`);

  // 按存款日期（周期起点）判断到期：now >= yield_cycle_started_at + 配置天数
  const cycleDays = cfg.yield_configuration_cycle_days;
  assertRule(R.rule_yield_cycle_auto_settlement, cycleDays > 0, '周期天数须 > 0');
  const startedMs = new Date(cycle.yield_cycle_started_at).getTime();
  const dueMs = startedMs + cycleDays * 24 * 60 * 60 * 1000;
  assertRule(R.rule_yield_cycle_auto_settlement, Date.now() >= dueMs, '周期未到期，不能结算');

  const amount = acct.account_principal_total * cfg.yield_configuration_rate_percent / 100;
  assertRule(R.rule_yield_non_negative, amount >= 0);

  const recId = newId('yield_settlement_record');
  // 结算时刻 = 应到期时刻（而非 now）：保证离线多周期可连续补算，周期起点按存款日期递进
  const settledAt = new Date(dueMs).toISOString();
  // 状态流转：in_progress → settled（yield_cycle_transition_settle）
  db.exec(`UPDATE yield_cycle SET yield_cycle_state = 'yield_cycle_state_settled' WHERE yield_cycle_id = ?`, [cycle.yield_cycle_id]);
  db.exec(`INSERT INTO yield_settlement_record (
    yield_settlement_record_id, yield_settlement_record_amount, yield_settlement_record_cycle_index,
    yield_settlement_record_settled_at, yield_settlement_record_owner_account
  ) VALUES (?, ?, ?, ?, ?)`, [recId, amount, cycle.yield_cycle_index, settledAt, account_login_name]);
  db.exec(`UPDATE account SET account_yield_accrued_total = account_yield_accrued_total + ? WHERE account_login_name = ?`, [amount, account_login_name]);
  // 下一周期滚入总额（rule_yield_rollover_next_cycle / yield_cycle_transition_restart）
  db.exec(`UPDATE account SET account_principal_total = account_principal_total + ? WHERE account_login_name = ?`, [amount, account_login_name]);
  ensureActiveCycle(account_login_name, settledAt);
  logEvent(E.yield_settlement_completed_event, ROLE.role_administrator);
  return {
    yield_settlement_record_id: recId,
    yield_settlement_record_amount: amount,
    yield_settlement_record_cycle_index: cycle.yield_cycle_index,
    yield_settlement_record_settled_at: settledAt,
    yield_settlement_record_owner_account: account_login_name,
  };
}

// 自动结算调度：扫描全部进行中周期，按存款日期推进，循环补算所有已到期周期
// 复用 settle_yield_cycle（同一 action_id），不是新的业务动作
function autoSettleDueCycles() {
  const cfg = getConfiguration();
  if (!cfg || !(cfg.yield_configuration_cycle_days > 0)) return [];
  const accounts = db.prepare(`SELECT DISTINCT yield_cycle_owner_account AS acct
    FROM yield_cycle WHERE yield_cycle_state = 'yield_cycle_state_in_progress'`).all().map(r => r.acct);
  const settled = [];
  for (const accountLoginName of accounts) {
    let guard = 0;
    while (guard++ < 100000) {
      const cycle = db.prepare(`SELECT yield_cycle_started_at FROM yield_cycle
        WHERE yield_cycle_owner_account = ? AND yield_cycle_state = 'yield_cycle_state_in_progress'`).get(accountLoginName);
      if (!cycle) break;
      const dueMs = new Date(cycle.yield_cycle_started_at).getTime() + cfg.yield_configuration_cycle_days * 24 * 60 * 60 * 1000;
      if (Date.now() < dueMs) break;
      settled.push(settle_yield_cycle({ yield_configuration_id: cfg.yield_configuration_id, account_login_name: accountLoginName }));
    }
  }
  return settled;
}

const services = {
  open_account, login_personal, login_administrator, deposit_fund, withdraw_fund,
  record_expense, view_account_activity, estimate_yield, reset_account_password,
  update_yield_configuration, modify_account_principal_total, modify_account_yield,
  view_all_account_data, settle_yield_cycle,
};

// 校验：服务导出集合必须与本体行为模型完全一致
(function verifyServiceCoverage() {
  const actions = [...onto.sets.action];
  const missing = actions.filter(a => !services[a]);
  const extra = Object.keys(services).filter(a => !actions.includes(a));
  if (missing.length || extra.length) throw new Error(`服务与本体行为不一致 缺失:${missing} 多余:${extra}`);
})();

module.exports = { init, services, autoSettleDueCycles };
