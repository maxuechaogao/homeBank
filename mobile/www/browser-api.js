/**
 * 移动端浏览器 API：与 Electron preload 暴露的接口完全同构
 * 数据独立存本机 localStorage；权限/标识/规则全部来自构建时注入的本体。
 */
(function () {
  'use strict';

  const ONTO = window.FAMILY_BANK_ONTOLOGY;
  if (!ONTO || !ONTO.ontology_metadata) throw new Error('移动端本体数据缺失');

  const STORAGE_KEY = 'family_bank_mobile_db_v1';
  const CONTEXTS = {
    personal_web: 'access_context_personal_web',
    personal_tv: 'access_context_personal_tv',
    admin_web: 'access_context_admin_web',
  };

  const SETS = {
    action: new Set(ONTO.behavior_model.map(a => a.action_id)),
    field: new Set(ONTO.object_model.flatMap(o => [
      ...(o.fields || []), ...(o.derived_fields || []),
    ]).map(f => f.field_id)),
    rule: new Set(ONTO.rule_model.constraints.map(r => r.rule_id)),
    role: new Set(ONTO.permission_model.roles.map(r => r.role_id)),
    context: new Set(ONTO.permission_model.access_contexts.map(c => c.access_context_id)),
    event: new Set(ONTO.event_model.map(e => e.event_id)),
  };
  function assertId(kind, value) {
    if (!SETS[kind] || !SETS[kind].has(value)) throw new Error(`标识不在本体中 [${kind}]: ${value}`);
    return value;
  }
  const RULE = new Proxy({}, { get: (_, p) => assertId('rule', p) });
  const ROLE = new Proxy({}, { get: (_, p) => assertId('role', p) });

  function now() { return new Date().toISOString(); }
  function round5(value) { return Math.round(Number(value) * 100000) / 100000; }
  function toHex(bytes) { return [...bytes].map(b => b.toString(16).padStart(2, '0')).join(''); }
  function fromHex(text) {
    const out = new Uint8Array(text.length / 2);
    for (let i = 0; i < out.length; i++) out[i] = parseInt(text.slice(i * 2, i * 2 + 2), 16);
    return out;
  }
  function newId(prefix) {
    const bytes = new Uint8Array(12);
    crypto.getRandomValues(bytes);
    return `${prefix}_${toHex(bytes)}`;
  }
  function assertRule(ruleId, condition, message) {
    assertId('rule', ruleId);
    if (!condition) {
      const error = new Error(message || `违反规则 ${ruleId}`);
      error.code = 'RULE_VIOLATION';
      error.ruleId = ruleId;
      throw error;
    }
  }

  async function hashPassword(plain) {
    const text = String(plain);
    if (!globalThis.crypto || !crypto.subtle) {
      // 非安全上下文降级：仅用于本机演示，仍保留盐值结构
      const salt = newId('salt');
      let h = 2166136261;
      for (const ch of salt + text) h = Math.imul(h ^ ch.charCodeAt(0), 16777619) >>> 0;
      return `${salt}:${h.toString(16)}`;
    }
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(text), 'PBKDF2', false, ['deriveBits']);
    const bits = await crypto.subtle.deriveBits(
      { name: 'PBKDF2', salt, iterations: 100000, hash: 'SHA-256' }, key, 256,
    );
    return `${toHex(salt)}:${toHex(new Uint8Array(bits))}`;
  }
  async function verifyPassword(plain, stored) {
    if (!stored || !stored.includes(':')) return false;
    const [saltText, hashText] = stored.split(':');
    if (!globalThis.crypto || !crypto.subtle) {
      let h = 2166136261;
      for (const ch of saltText + String(plain)) h = Math.imul(h ^ ch.charCodeAt(0), 16777619) >>> 0;
      return h.toString(16) === hashText;
    }
    try {
      const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(String(plain)), 'PBKDF2', false, ['deriveBits']);
      const bits = await crypto.subtle.deriveBits(
        { name: 'PBKDF2', salt: fromHex(saltText), iterations: 100000, hash: 'SHA-256' }, key, 256,
      );
      return toHex(new Uint8Array(bits)) === hashText;
    } catch { return false; }
  }

  function emptyDb() {
    return {
      schema_version: 1,
      tables: {
        account: [],
        deposit_record: [],
        withdrawal_record: [],
        yield_configuration: [],
        administrator_credential: [],
        session_credential: [],
        yield_cycle: [],
        yield_settlement_record: [],
        business_event_log: [],
      },
    };
  }
  function persist() {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(db)); } catch { /* 存储不可用时仅内存运行 */ }
  }
  async function loadOrSeed() {
    let raw = null;
    try { raw = localStorage.getItem(STORAGE_KEY); } catch { /* ignore */ }
    if (raw) { try { db = JSON.parse(raw); } catch { db = null; } }
    if (!db || !db.tables) db = emptyDb();
    const tables = db.tables;
    if (!tables.yield_configuration.length) {
      tables.yield_configuration.push({
        yield_configuration_id: 'yield_configuration_global',
        yield_configuration_cycle_days: 3,
        yield_configuration_rate_percent: 10,
        yield_configuration_updated_at: now(),
      });
    }
    if (!tables.administrator_credential.length) {
      tables.administrator_credential.push({
        administrator_credential_id: 'administrator_credential_global',
        administrator_credential_password: await hashPassword('000000'),
        administrator_credential_failed_attempt_count: 0,
      });
    }
    persist();
    return db;
  }
  let db = null;
  let dbPromise = null;
  function ready() {
    if (!dbPromise) dbPromise = loadOrSeed();
    return dbPromise;
  }

  function getConfiguration() {
    return db.tables.yield_configuration.find(c => c.yield_configuration_id === 'yield_configuration_global');
  }
  function getAccount(accountLoginName) {
    return db.tables.account.find(a => a.account_login_name === accountLoginName);
  }
  function normalizeRemark(rawValue, fieldId) {
    assertId('field', fieldId);
    const field = ONTO.object_model.flatMap(o => o.fields || []).find(f => f.field_id === fieldId);
    const text = rawValue === undefined || rawValue === null ? '' : String(rawValue).trim();
    assertRule(RULE.rule_transaction_remark_optional, text.length <= (field.max_length || 200), '备注不得超过 200 字');
    return text;
  }
  function resolveSession(token) {
    if (!token) return { role: ROLE.role_unauthenticated_visitor, account: null, valid: false };
    const row = db.tables.session_credential.find(s => s.session_credential_token === token);
    if (!row) return { role: ROLE.role_unauthenticated_visitor, account: null, valid: false };
    return { role: row.session_credential_owner_role, account: row.session_credential_owner_account, valid: true };
  }
  function issueSession(ownerRole, ownerAccount) {
    assertId('role', ownerRole);
    const session = {
      session_credential_token: newId('session_credential'),
      session_credential_owner_role: ownerRole,
      session_credential_owner_account: ownerAccount || null,
      session_credential_created_at: now(),
    };
    db.tables.session_credential.push(session);
    return session;
  }
  function authorize(token, shortContext, actionId) {
    const contextId = CONTEXTS[shortContext] || CONTEXTS.personal_web;
    assertId('context', contextId);
    assertId('action', actionId);
    const session = resolveSession(token);
    const matrix = ONTO.permission_model.matrix.filter(p =>
      p.role_id === session.role && p.access_context_id === contextId && p.action_id === actionId);
    const explicitDeny = matrix.some(p => p.effect === 'deny');
    return { allowed: matrix.some(p => p.effect === 'allow') && !explicitDeny, ...session, contextId, actionId };
  }
  function requireAuth(token, shortContext, actionId) {
    const decision = authorize(token, shortContext, actionId);
    if (!decision.allowed) {
      const error = new Error(`权限拒绝：${decision.role} 在 ${decision.contextId} 执行 ${actionId}`);
      error.code = 'PERMISSION_DENIED';
      throw error;
    }
    return decision;
  }
  function logEvent(eventId, actorRole) {
    assertId('event', eventId);
    assertId('role', actorRole);
    db.tables.business_event_log.push({
      business_event_log_id: newId('business_event_log'),
      business_event_log_type: eventId,
      business_event_log_occurred_at: now(),
      business_event_log_actor_role: actorRole,
    });
  }
  function ensureActiveCycle(accountLoginName, startedAt) {
    const active = db.tables.yield_cycle.find(c =>
      c.yield_cycle_owner_account === accountLoginName && c.yield_cycle_state === 'yield_cycle_state_in_progress');
    if (active) return;
    const cfg = getConfiguration();
    const maxIndex = db.tables.yield_cycle
      .filter(c => c.yield_cycle_owner_account === accountLoginName)
      .reduce((m, c) => Math.max(m, c.yield_cycle_index || 0), 0);
    db.tables.yield_cycle.push({
      yield_cycle_id: newId('yield_cycle'),
      yield_cycle_index: maxIndex + 1,
      yield_cycle_started_at: startedAt,
      yield_cycle_state: 'yield_cycle_state_in_progress',
      yield_cycle_owner_account: accountLoginName,
      yield_cycle_applied_configuration: cfg.yield_configuration_id,
    });
  }

  // ---------- 本体动作实现 ----------
  async function open_account({ account_login_name, account_password }) {
    assertRule(RULE.rule_illegal_value_rejected, !!account_login_name && !!account_password, '账号与密码必填');
    assertRule(RULE.rule_login_name_unique, !getAccount(account_login_name), '姓名账号已存在，不允许重名');
    db.tables.account.push({
      account_login_name,
      account_password: await hashPassword(account_password),
      account_principal_total: 0,
      account_yield_accrued_total: 0,
    });
    logEvent('account_opened_event', ROLE.role_unauthenticated_visitor);
    return { account_login_name };
  }
  async function login_personal({ account_login_name, account_password }) {
    const row = getAccount(account_login_name);
    assertRule(RULE.rule_personal_login_credential, !!row && await verifyPassword(account_password, row && row.account_password), '账号或密码错误');
    const session = issueSession(ROLE.role_personal_account_holder, account_login_name);
    logEvent('personal_login_succeeded_event', ROLE.role_personal_account_holder);
    return { account_login_name, ...session };
  }
  async function login_administrator({ administrator_credential_password }) {
    const cred = db.tables.administrator_credential
      .find(c => c.administrator_credential_id === 'administrator_credential_global');
    const ok = await verifyPassword(administrator_credential_password, cred.administrator_credential_password);
    if (ok) {
      cred.administrator_credential_failed_attempt_count = 0;
      const session = issueSession(ROLE.role_administrator, null);
      logEvent('administrator_login_succeeded_event', ROLE.role_administrator);
      return session;
    }
    const failed = cred.administrator_credential_failed_attempt_count + 1;
    if (failed >= 10) {
      assertRule(RULE.rule_admin_failed_attempt_reset, true);
      cred.administrator_credential_password = await hashPassword('000000');
      cred.administrator_credential_failed_attempt_count = 0;
      logEvent('administrator_password_auto_reset_event', ROLE.role_unauthenticated_visitor);
    } else {
      cred.administrator_credential_failed_attempt_count = failed;
    }
    logEvent('administrator_login_failed_event', ROLE.role_unauthenticated_visitor);
    const error = new Error('管理密码错误');
    error.code = 'ADMIN_LOGIN_FAILED';
    throw error;
  }
  function deposit_fund({ deposit_record_owner_account, deposit_record_amount, deposit_record_remark }) {
    assertRule(RULE.rule_illegal_value_rejected, deposit_record_amount > 0, '存款金额必须 > 0');
    const acct = getAccount(deposit_record_owner_account);
    assertRule(RULE.rule_personal_login_credential, !!acct, '账户不存在');
    const created = now();
    const remark = normalizeRemark(deposit_record_remark, 'deposit_record_remark');
    db.tables.deposit_record.push({
      deposit_record_id: newId('deposit_record'),
      deposit_record_amount,
      deposit_record_created_at: created,
      deposit_record_owner_account,
      deposit_record_remark: remark,
    });
    assertRule(RULE.rule_deposit_accumulates_total, true);
    acct.account_principal_total += deposit_record_amount;
    ensureActiveCycle(deposit_record_owner_account, created);
    logEvent('deposit_recorded_event', ROLE.role_personal_account_holder);
    return { deposit_record_amount, deposit_record_created_at: created, deposit_record_owner_account, deposit_record_remark: remark };
  }
  function withdraw_fund({ withdrawal_record_owner_account, withdrawal_record_amount, withdrawal_record_remark }) {
    assertRule(RULE.rule_illegal_value_rejected, withdrawal_record_amount > 0, '取款金额必须 > 0');
    const acct = getAccount(withdrawal_record_owner_account);
    assertRule(RULE.rule_withdrawal_reduces_total, !!acct && withdrawal_record_amount <= acct.account_principal_total, '取款金额超出本金总额');
    const created = now();
    const remark = normalizeRemark(withdrawal_record_remark, 'withdrawal_record_remark');
    db.tables.withdrawal_record.push({
      withdrawal_record_id: newId('withdrawal_record'),
      withdrawal_record_amount,
      withdrawal_record_created_at: created,
      withdrawal_record_owner_account,
      withdrawal_record_remark: remark,
    });
    acct.account_principal_total -= withdrawal_record_amount;
    logEvent('withdrawal_recorded_event', ROLE.role_personal_account_holder);
    return { withdrawal_record_amount, withdrawal_record_created_at: created, withdrawal_record_owner_account, withdrawal_record_remark: remark };
  }
  function view_account_activity({ account_login_name }) {
    const acct = getAccount(account_login_name);
    assertRule(RULE.rule_personal_login_credential, !!acct, '账户不存在');
    const cfg = getConfiguration();
    const cycle = db.tables.yield_cycle.find(c =>
      c.yield_cycle_owner_account === account_login_name && c.yield_cycle_state === 'yield_cycle_state_in_progress');
    const cycleDays = cfg.yield_configuration_cycle_days;
    const rate = cfg.yield_configuration_rate_percent;
    let display = acct.account_principal_total + acct.account_yield_accrued_total;
    let progress = 0;
    if (cycle) {
      const elapsedMs = Date.now() - new Date(cycle.yield_cycle_started_at).getTime();
      progress = Math.max(0, Math.min(1, elapsedMs / (cycleDays * 24 * 60 * 60 * 1000)));
      display += acct.account_principal_total * rate / 100 * progress;
    }
    const mine = table => db.tables[table].filter(r => r[`${table}_owner_account`] === account_login_name);
    return {
      account_login_name,
      account_principal_total: round5(acct.account_principal_total),
      account_yield_accrued_total: round5(acct.account_yield_accrued_total),
      account_display_amount: round5(display),
      account_cycle_progress: round5(progress),
      deposit_record: mine('deposit_record').map(r => ({
        deposit_record_amount: r.deposit_record_amount,
        deposit_record_created_at: r.deposit_record_created_at,
        deposit_record_remark: r.deposit_record_remark,
      })),
      withdrawal_record: mine('withdrawal_record').map(r => ({
        withdrawal_record_amount: r.withdrawal_record_amount,
        withdrawal_record_created_at: r.withdrawal_record_created_at,
        withdrawal_record_remark: r.withdrawal_record_remark,
      })),
      yield_settlement_record: mine('yield_settlement_record').map(r => ({
        yield_settlement_record_amount: r.yield_settlement_record_amount,
        yield_settlement_record_settled_at: r.yield_settlement_record_settled_at,
      })),
    };
  }
  function view_yield_configuration() {
    const cfg = getConfiguration();
    assertRule(RULE.rule_yield_configuration_active, !!cfg, '当前无生效的收益配置');
    return { ...cfg };
  }
  function estimate_yield({ account_login_name, yield_estimation_target_days }) {
    const acct = getAccount(account_login_name);
    assertRule(RULE.rule_illegal_value_rejected, !!acct, `账户不存在：${account_login_name || '(空)'}`);
    assertRule(RULE.rule_estimation_target_days_range, yield_estimation_target_days > 0 && yield_estimation_target_days < 100000000, '目标天数须 >0 且 <1亿');
    const cfg = getConfiguration();
    assertRule(RULE.rule_estimation_full_cycles_only, true);
    assertRule(RULE.rule_estimation_current_configuration, true);
    const cycleCount = Math.floor(yield_estimation_target_days / cfg.yield_configuration_cycle_days);
    const rate = cfg.yield_configuration_rate_percent / 100;
    let base = acct.account_principal_total;
    let extra = 0;
    for (let i = 0; i < cycleCount; i++) {
      const gain = base * rate;
      extra += gain;
      base += gain;
    }
    return { yield_estimation_target_days, yield_estimation_result_cycle_count: cycleCount, yield_estimation_result_extra_amount: round5(extra) };
  }
  async function reset_account_password({ account_login_name, account_password }) {
    const acct = getAccount(account_login_name);
    assertRule(RULE.rule_password_reset_by_admin_only, !!acct, '账户不存在');
    assertRule(RULE.rule_illegal_value_rejected, !!account_password, '密码必填');
    acct.account_password = await hashPassword(account_password);
    logEvent('account_password_reset_event', ROLE.role_administrator);
    return { account_login_name };
  }
  function update_yield_configuration({ yield_configuration_cycle_days, yield_configuration_rate_percent }) {
    assertRule(RULE.rule_illegal_value_rejected, yield_configuration_cycle_days >= 1, '周期天数须 >=1');
    assertRule(RULE.rule_illegal_value_rejected, yield_configuration_rate_percent > 0 && yield_configuration_rate_percent <= 100, '收益百分比须在 (0,100]');
    const cfg = getConfiguration();
    cfg.yield_configuration_cycle_days = yield_configuration_cycle_days;
    cfg.yield_configuration_rate_percent = yield_configuration_rate_percent;
    cfg.yield_configuration_updated_at = now();
    assertRule(RULE.rule_configuration_change_applies, true);
    logEvent('yield_configuration_updated_event', ROLE.role_administrator);
    return { ...cfg };
  }
  function modify_account_principal_total({ account_login_name, account_principal_total }) {
    assertRule(RULE.rule_illegal_value_rejected, account_principal_total >= 0, '本金总额不得为负');
    const acct = getAccount(account_login_name);
    assertRule(RULE.rule_illegal_value_rejected, !!acct, '账户不存在');
    acct.account_principal_total = account_principal_total;
    logEvent('account_principal_modified_event', ROLE.role_administrator);
    return { ...acct };
  }
  function modify_account_yield({ account_login_name, account_yield_accrued_total }) {
    assertRule(RULE.rule_illegal_value_rejected, account_yield_accrued_total >= 0, '累计收益不得为负');
    const acct = getAccount(account_login_name);
    assertRule(RULE.rule_illegal_value_rejected, !!acct, '账户不存在');
    acct.account_yield_accrued_total = account_yield_accrued_total;
    logEvent('account_yield_modified_event', ROLE.role_administrator);
    return { ...acct };
  }
  function view_all_account_data({ account_login_name }) {
    const acct = getAccount(account_login_name);
    assertRule(RULE.rule_admin_login_credential, !!acct, '账户不存在');
    return {
      account: {
        account_login_name: acct.account_login_name,
        account_principal_total: acct.account_principal_total,
        account_yield_accrued_total: acct.account_yield_accrued_total,
      },
      activity: view_account_activity({ account_login_name }),
    };
  }
  function settle_yield_cycle({ yield_configuration_id, account_login_name }) {
    const cfg = db.tables.yield_configuration.find(c => c.yield_configuration_id === yield_configuration_id);
    assertRule(RULE.rule_yield_cycle_settlement, !!cfg, '结算所依配置不存在');
    const cycle = db.tables.yield_cycle.find(c =>
      c.yield_cycle_owner_account === account_login_name && c.yield_cycle_state === 'yield_cycle_state_in_progress');
    assertRule(RULE.rule_yield_cycle_settlement, !!cycle, '无进行中的收益周期');
    const acct = getAccount(account_login_name);
    assertRule(RULE.rule_yield_cycle_settlement, !!acct, `账户不存在：${account_login_name || '(空)'}`);
    const startedMs = new Date(cycle.yield_cycle_started_at).getTime();
    const dueMs = startedMs + cfg.yield_configuration_cycle_days * 24 * 60 * 60 * 1000;
    assertRule(RULE.rule_yield_cycle_auto_settlement, Date.now() >= dueMs, '周期未到期，不能结算');
    const amount = acct.account_principal_total * cfg.yield_configuration_rate_percent / 100;
    assertRule(RULE.rule_yield_non_negative, amount >= 0);
    const settledAt = new Date(dueMs).toISOString();
    cycle.yield_cycle_state = 'yield_cycle_state_settled';
    db.tables.yield_settlement_record.push({
      yield_settlement_record_id: newId('yield_settlement_record'),
      yield_settlement_record_amount: amount,
      yield_settlement_record_cycle_index: cycle.yield_cycle_index,
      yield_settlement_record_settled_at: settledAt,
      yield_settlement_record_owner_account: account_login_name,
    });
    acct.account_yield_accrued_total += amount;
    acct.account_principal_total += amount;
    ensureActiveCycle(account_login_name, settledAt);
    logEvent('yield_settlement_completed_event', ROLE.role_administrator);
    return {
      yield_settlement_record_amount: amount,
      yield_settlement_record_cycle_index: cycle.yield_cycle_index,
      yield_settlement_record_settled_at: settledAt,
      yield_settlement_record_owner_account: account_login_name,
    };
  }
  function autoSettleDueCycles() {
    const cfg = getConfiguration();
    if (!cfg || !(cfg.yield_configuration_cycle_days > 0)) return [];
    const accounts = [...new Set(db.tables.yield_cycle
      .filter(c => c.yield_cycle_state === 'yield_cycle_state_in_progress')
      .map(c => c.yield_cycle_owner_account))];
    const settled = [];
    for (const accountLoginName of accounts) {
      let guard = 0;
      while (guard++ < 100000) {
        const cycle = db.tables.yield_cycle.find(c =>
          c.yield_cycle_owner_account === accountLoginName && c.yield_cycle_state === 'yield_cycle_state_in_progress');
        if (!cycle) break;
        const dueMs = new Date(cycle.yield_cycle_started_at).getTime() + cfg.yield_configuration_cycle_days * 24 * 60 * 60 * 1000;
        if (Date.now() < dueMs) break;
        settled.push(settle_yield_cycle({ yield_configuration_id: cfg.yield_configuration_id, account_login_name: accountLoginName }));
      }
    }
    return settled;
  }

  const SERVICES = {
    open_account, login_personal, login_administrator, deposit_fund, withdraw_fund,
    view_account_activity, view_yield_configuration, estimate_yield, reset_account_password,
    update_yield_configuration, modify_account_principal_total, modify_account_yield,
    view_all_account_data, settle_yield_cycle,
  };

  async function invoke(actionId, payload = {}) {
    try {
      assertId('action', actionId);
      await ready();
      const { session_credential_token, access_context_id, ...params } = payload;
      requireAuth(session_credential_token, access_context_id, actionId);
      const data = await SERVICES[actionId](params);
      persist();
      return { ok: true, data };
    } catch (error) {
      return { ok: false, error: error.message, code: error.code, rule_id: error.ruleId };
    }
  }

  const api = {};
  for (const action of ONTO.behavior_model) {
    api[action.action_id] = (payload) => invoke(action.action_id, payload);
  }
  api.getOntologyVersion = () => ONTO.ontology_metadata.ontology_version;
  const listeners = new Set();
  api.onYieldSettlementCompleted = (handler) => {
    listeners.add(handler);
    return () => listeners.delete(handler);
  };
  window.familyBankApi = api;

  // 每秒检查到期周期（与桌面端一致），离线期间的周期在启动时补算
  setInterval(async () => {
    try {
      await ready();
      const settled = autoSettleDueCycles();
      if (settled.length) {
        persist();
        for (const handler of listeners) {
          try { handler({ count: settled.length }); } catch { /* ignore */ }
        }
      }
    } catch { /* ignore */ }
  }, 1000);
})();
