/**
 * 渲染进程：数据绑定全部使用本体 field_id；动作全部使用本体 action_id
 * 交互遵循 C 端产品范式：总览优先、卡片化信息层级、Toast 反馈、明细分 Tab
 */
const api = window.familyBankApi;
const $ = id => document.getElementById(id);

// 会话状态（本体 session_credential）
let session = {
  session_credential_token: null,
  session_credential_owner_role: null,
  session_credential_owner_account: null,
};
let deviceMode = 'web';
let activityTimer = null;
let activeRecordTab = 'deposit';

// 页面清单：个人端已移除存款（本体 v1.2.0 显式 deny）
const PAGES = {
  guest: ['login_personal', 'open_account', 'login_administrator'],
  personal: ['view_account_activity', 'withdraw_fund', 'record_expense', 'estimate_yield'],
  admin: ['view_all_account_data', 'deposit_fund', 'update_yield_configuration', 'settle_yield_cycle',
          'withdraw_fund', 'record_expense', 'estimate_yield'],
};
const LABELS = {
  login_personal: ['个人登录', 'i-users'], open_account: ['开户', 'i-users'], login_administrator: ['管理员登录', 'i-cog'],
  view_account_activity: ['账户总览', 'i-home'], deposit_fund: ['办理存款', 'i-in'], withdraw_fund: ['取款', 'i-out'],
  record_expense: ['记支出', 'i-note'], estimate_yield: ['收益预估', 'i-chart'], view_all_account_data: ['账户管理', 'i-users'],
  update_yield_configuration: ['收益配置', 'i-cog'], settle_yield_cycle: ['自动结算', 'i-refresh'],
};
const GROUPS = { guest: '账户入口', personal: '我的账户', admin: '管理后台' };

function currentRole() {
  if (session.session_credential_owner_role === 'role_administrator') return 'admin';
  if (session.session_credential_owner_role === 'role_personal_account_holder') return 'personal';
  return 'guest';
}
function accessContextId() {
  if (currentRole() === 'admin') return 'admin_web';
  return deviceMode === 'tv' ? 'personal_tv' : 'personal_web';
}
// 登录类动作在本体中授权于"目标场景"
function contextForAction(actionId) {
  if (actionId === 'login_administrator') return 'admin_web';
  return accessContextId();
}
function pageSet(role) {
  if (deviceMode === 'tv') {
    if (role === 'guest') return ['login_personal'];
    if (role === 'admin') return [];
    return PAGES.personal;
  }
  return PAGES[role];
}

function renderNav() {
  const role = currentRole();
  const pages = pageSet(role);
  const nav = $('nav');
  nav.innerHTML = '';
  if (!pages.length) {
    nav.innerHTML = '<div class="nav-group">提示</div><div class="nav-item">管理后台不支持电视端，请切换到电脑端</div>';
    return;
  }
  nav.innerHTML += `<div class="nav-group">${GROUPS[role]}</div>`;
  for (const p of pages) {
    const [label, icon] = LABELS[p] || [p, 'i-info'];
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'nav-item';
    b.dataset.page = p;
    b.innerHTML = `<svg class="ico"><use href="#${icon}"/></svg><span>${label}</span>`;
    b.onclick = () => showPage(p);
    nav.appendChild(b);
  }
  $('logoutBtn').hidden = role === 'guest';
}

function refreshIdentity() {
  const role = currentRole();
  $('identity').textContent = role === 'admin' ? '管理员'
    : role === 'personal' ? `个人：${session.session_credential_owner_account}` : '未登录';
}

function showPage(actionId) {
  document.querySelectorAll('.page').forEach(p => p.classList.remove('active'));
  document.querySelectorAll('.nav-item').forEach(b => b.classList.toggle('active', b.dataset.page === actionId));
  const target = $('page-' + actionId);
  if (target) target.classList.add('active');
  if (activityTimer) { clearInterval(activityTimer); activityTimer = null; }
  if (actionId === 'view_account_activity') {
    refreshActivity();
    activityTimer = setInterval(refreshActivity, 1000);
  }
  // 预填归属账户（管理员登录时无个人账户，留空由管理员指定）
  const owner = session.session_credential_owner_account;
  if (owner) {
    ['withdraw_fund_owner', 'expense_owner', 'estimate_owner', 'settle_owner'].forEach(id => {
      if ($(id) && !$(id).value) $(id).value = owner;
    });
  }
}

// ---------- Toast 反馈 ----------
function toast(text, ok) {
  const root = $('toast-root');
  const el = document.createElement('div');
  el.className = 'toast ' + (ok ? 'ok' : 'err');
  el.innerHTML = `<svg class="ico"><use href="#${ok ? 'i-check' : 'i-info'}"/></svg><span></span>`;
  el.querySelector('span').textContent = text;
  root.appendChild(el);
  setTimeout(() => { el.classList.add('out'); setTimeout(() => el.remove(), 300); }, ok ? 2600 : 4000);
}
function notify(e) { toast(e.message, false); }

// ---------- 统一调用 ----------
async function call(actionId, params) {
  const payload = {
    ...params,
    session_credential_token: session.session_credential_token,
    access_context_id: contextForAction(actionId),
  };
  const res = await api[actionId](payload);
  if (!res.ok) {
    const err = new Error(res.error + (res.rule_id ? `（${res.rule_id}）` : ''));
    err.rule_id = res.rule_id;
    throw err;
  }
  return res.data;
}
function fmt(n) { return Number(n || 0).toFixed(5); }
function assertOwner(owner) {
  if (!owner) throw new Error('请先指定归属账户（登录个人账号或手动填写姓名）');
  return owner;
}
function clearSession() {
  session = { session_credential_token: null, session_credential_owner_role: null, session_credential_owner_account: null };
  refreshIdentity();
  renderNav();
  showPage('login_personal');
}

// ---------- 认证 ----------
async function doOpenAccount() {
  try {
    const d = await call('open_account', {
      account_login_name: $('open_account_login_name').value.trim(),
      account_password: $('open_account_password').value,
    });
    toast(`开户成功，欢迎 ${d.account_login_name}`, true);
    $('open_account_password').value = '';
    showPage('login_personal');
    $('login_personal_login_name').value = d.account_login_name;
    $('login_personal_password').focus();
  } catch (e) { notify(e); }
}
async function doLoginPersonal() {
  try {
    const d = await call('login_personal', {
      account_login_name: $('login_personal_login_name').value.trim(),
      account_password: $('login_personal_password').value,
    });
    session = {
      session_credential_token: d.session_credential_token,
      session_credential_owner_role: d.session_credential_owner_role,
      session_credential_owner_account: d.account_login_name,
    };
    $('login_personal_password').value = '';
    refreshIdentity(); renderNav(); showPage('view_account_activity');
  } catch (e) { notify(e); }
}
async function doLoginAdmin() {
  try {
    const d = await call('login_administrator', {
      administrator_credential_password: $('admin_password').value,
    });
    session = {
      session_credential_token: d.session_credential_token,
      session_credential_owner_role: d.session_credential_owner_role,
      session_credential_owner_account: d.session_credential_owner_account,
    };
    $('admin_password').value = '';
    refreshIdentity(); renderNav(); showPage('view_all_account_data');
  } catch (e) { notify(e); }
}

// ---------- 账户总览 ----------
async function refreshActivity() {
  try {
    const d = await call('view_account_activity', { account_login_name: session.session_credential_owner_account });
    $('activity_display').textContent = fmt(d.account_display_amount);
    $('activity_principal').textContent = fmt(d.account_principal_total);
    $('activity_yield').textContent = fmt(d.account_yield_accrued_total);
    const pct = (d.account_cycle_progress * 100).toFixed(2);
    $('activity_progress').textContent = pct + '%';
    $('activity_bar').style.width = pct + '%';
    renderTables(d);
  } catch (e) {
    if (activityTimer) { clearInterval(activityTimer); activityTimer = null; }
    notify(e);
  }
}
function renderTables(d) {
  const defs = {
    deposit: ['存款明细', d.deposit_record, [['deposit_record_amount', '存款金额'], ['deposit_record_created_at', '存款时间']]],
    withdrawal: ['取款明细', d.withdrawal_record, [['withdrawal_record_amount', '取款金额'], ['withdrawal_record_created_at', '取款时间']]],
    expense: ['支出明细', d.expense_record, [['expense_record_amount', '支出金额'], ['expense_record_occurred_at', '支出时间']]],
    yield: ['收益结算', d.yield_settlement_record, [['yield_settlement_record_amount', '结算金额'], ['yield_settlement_record_settled_at', '结算时间']]],
  };
  const [title, arr, cols] = defs[activeRecordTab];
  const host = $('activity_tables');
  if (!arr || !arr.length) {
    host.innerHTML = `<div class="records-body"><div class="empty">暂无${title}记录</div></div>`;
    return;
  }
  const head = cols.map(c => `<th>${c[1]}</th>`).join('');
  const body = arr.map(r => `<tr>${cols.map(c => `<td>${fmt(r[c[0]])}</td>`).join('')}</tr>`).join('');
  host.innerHTML = `<div class="records-body"><h3>${title}</h3><table><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table></div>`;
}

// ---------- 个人业务 ----------
async function doWithdraw() {
  try {
    const owner = assertOwner($('withdraw_fund_owner').value.trim());
    await call('withdraw_fund', {
      withdrawal_record_owner_account: owner,
      withdrawal_record_amount: Number($('withdraw_fund_amount').value),
    });
    $('withdraw_fund_amount').value = '';
    toast('取款成功', true);
  } catch (e) { notify(e); }
}
async function doExpense() {
  try {
    const owner = assertOwner($('expense_owner').value.trim());
    const at = $('expense_occurred_at').value;
    await call('record_expense', {
      expense_record_owner_account: owner,
      expense_record_amount: Number($('expense_amount').value),
      ...(at ? { expense_record_occurred_at: new Date(at).toISOString() } : {}),
    });
    $('expense_amount').value = ''; $('expense_occurred_at').value = '';
    toast('支出已记录', true);
  } catch (e) { notify(e); }
}
async function doEstimate() {
  try {
    const owner = assertOwner($('estimate_owner').value.trim() || session.session_credential_owner_account);
    const d = await call('estimate_yield', {
      account_login_name: owner,
      yield_estimation_target_days: Number($('estimate_days').value),
    });
    $('estimate_result').hidden = false;
    $('estimate_cycles').textContent = d.yield_estimation_result_cycle_count;
    $('estimate_extra').textContent = fmt(d.yield_estimation_result_extra_amount);
    toast('预估完成（结果不保存）', true);
  } catch (e) { notify(e); }
}

// ---------- 管理后台 ----------
async function previewDepositAccount() {
  try {
    const name = assertOwner($('deposit_fund_owner').value.trim());
    const d = await call('view_all_account_data', { account_login_name: name });
    $('deposit_preview').textContent = `✓ ${name} 当前本金 ${fmt(d.account.account_principal_total)} 元，累计收益 ${fmt(d.account.account_yield_accrued_total)} 元`;
    $('deposit_preview').style.color = 'var(--ok)';
  } catch (e) {
    $('deposit_preview').textContent = e.message;
    $('deposit_preview').style.color = 'var(--err)';
  }
}
async function doDeposit() {
  try {
    const owner = assertOwner($('deposit_fund_owner').value.trim());
    await call('deposit_fund', {
      deposit_record_owner_account: owner,
      deposit_record_amount: Number($('deposit_fund_amount').value),
    });
    $('deposit_fund_amount').value = '';
    toast(`存款成功，已存入 ${owner}`, true);
    previewDepositAccount();
  } catch (e) { notify(e); }
}
async function doViewAll() {
  try {
    const name = assertOwner($('admin_account_name').value.trim());
    const d = await call('view_all_account_data', { account_login_name: name });
    $('admin_account_info').innerHTML = `<div class="metric-grid">
      <div class="metric"><span>本金总额</span><b>${fmt(d.account.account_principal_total)}</b></div>
      <div class="metric"><span>累计额外收益</span><b>${fmt(d.account.account_yield_accrued_total)}</b></div>
      <div class="metric"><span>账户总额</span><b>${fmt(d.activity.account_display_amount)}</b></div></div>`;
    $('admin_principal').value = d.account.account_principal_total;
    $('admin_yield').value = d.account.account_yield_accrued_total;
    toast(`已加载 ${name} 的账户信息`, true);
  } catch (e) { notify(e); }
}
async function doModifyPrincipal() {
  try {
    await call('modify_account_principal_total', {
      account_login_name: $('admin_account_name').value.trim(),
      account_principal_total: Number($('admin_principal').value),
    });
    toast('本金已修改', true);
  } catch (e) { notify(e); }
}
async function doModifyYield() {
  try {
    await call('modify_account_yield', {
      account_login_name: $('admin_account_name').value.trim(),
      account_yield_accrued_total: Number($('admin_yield').value),
    });
    toast('累计收益已修改', true);
  } catch (e) { notify(e); }
}
async function doResetPassword() {
  try {
    await call('reset_account_password', {
      account_login_name: $('admin_account_name').value.trim(),
      account_password: $('admin_new_password').value,
    });
    $('admin_new_password').value = '';
    toast('密码已重置', true);
  } catch (e) { notify(e); }
}
async function doConfig() {
  try {
    await call('update_yield_configuration', {
      yield_configuration_cycle_days: Number($('config_cycle_days').value),
      yield_configuration_rate_percent: Number($('config_rate_percent').value),
    });
    toast('配置已保存，按新规则结算', true);
  } catch (e) { notify(e); }
}
async function doSettle() {
  try {
    const d = await call('settle_yield_cycle', {
      yield_configuration_id: 'yield_configuration_global',
      account_login_name: $('settle_owner').value.trim(),
    });
    $('settle_result').hidden = false;
    $('settle_amount').textContent = fmt(d.yield_settlement_record_amount);
    $('settle_index').textContent = d.yield_settlement_record_cycle_index;
    toast('结算完成，收益已滚入本金', true);
  } catch (e) { notify(e); }
}

// ---------- 事件绑定 ----------
document.querySelectorAll('.auth-tabs button').forEach(b => {
  b.onclick = () => showPage(b.dataset.auth);
});
document.querySelectorAll('#activity_tabs button').forEach(b => {
  b.onclick = () => {
    activeRecordTab = b.dataset.tab;
    document.querySelectorAll('#activity_tabs button').forEach(x => x.classList.toggle('active', x === b));
    refreshActivity();
  };
});
document.querySelectorAll('.mode-switch button').forEach(b => {
  b.onclick = () => {
    deviceMode = b.dataset.mode;
    document.querySelectorAll('.mode-switch button').forEach(x => x.classList.toggle('active', x === b));
    document.body.classList.toggle('tv', deviceMode === 'tv');
    renderNav();
    showPage(currentRole() === 'guest' ? 'login_personal' : currentRole() === 'admin' ? 'view_all_account_data' : 'view_account_activity');
  };
});
$('logoutBtn').onclick = clearSession;

// TV 遥控器：方向键移动焦点
document.addEventListener('keydown', e => {
  if (deviceMode !== 'tv') return;
  if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) return;
  const focusables = [...document.querySelectorAll('nav .nav-item:not([disabled]), .page.active input, .page.active button')];
  const i = focusables.indexOf(document.activeElement);
  const next = e.key === 'ArrowDown' || e.key === 'ArrowRight'
    ? Math.min(i + 1, focusables.length - 1) : Math.max(i - 1, 0);
  if (focusables[next]) { e.preventDefault(); focusables[next].focus(); }
});

(async function init() {
  try {
    $('version').textContent = await api.getOntologyVersion();
    // 周期到期自动结算完成：提示并刷新账户页（本体 event_id 通道）
    if (api.onYieldSettlementCompleted) {
      api.onYieldSettlementCompleted(payload => {
        toast(`系统已自动结算 ${payload.count} 个到期周期，收益已滚入本金`, true);
        if (currentRole() !== 'guest') refreshActivity();
      });
    }
    refreshIdentity();
    renderNav();
    showPage('login_personal');
  } catch (e) {
    toast('初始化失败：' + e.message, false);
  }
})();
