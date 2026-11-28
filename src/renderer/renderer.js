/**
 * 渲染进程：数据绑定全部使用本体 field_id；动作全部使用本体 action_id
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

// 页面分组（对应本体 access_context_id + 权限矩阵）
const PAGES = {
  guest: ['open_account', 'login_personal', 'login_administrator'],
  personal: ['view_account_activity', 'deposit_fund', 'withdraw_fund', 'record_expense', 'estimate_yield'],
  admin: ['view_all_account_data', 'update_yield_configuration', 'settle_yield_cycle', 'deposit_fund', 'withdraw_fund', 'record_expense', 'estimate_yield'],
};

function currentRole() {
  if (session.session_credential_owner_role === 'role_administrator') return 'admin';
  if (session.session_credential_owner_role === 'role_personal_account_holder') return 'personal';
  return 'guest';
}

function accessContextId() {
  if (currentRole() === 'admin') return 'admin_web';
  return deviceMode === 'tv' ? 'personal_tv' : 'personal_web';
}

// 登录类动作在本体中授权于"目标场景"：admin 登录属于 admin_web（未登录时也须用它）
function contextForAction(actionId) {
  if (actionId === 'login_administrator') return 'admin_web';
  return accessContextId();
}

function renderNav() {
  const role = currentRole();
  let pages = PAGES[role];
  // 电视端仅个人业务（管理员不得在电视端查看：permission_deny_admin_tv_access）
  if (deviceMode === 'tv') {
    if (role === 'guest') pages = ['login_personal'];
    else if (role === 'admin') pages = [];
    else pages = PAGES.personal;
  }
  const labels = {
    open_account: '开户', login_personal: '个人登录', login_administrator: '管理员登录',
    view_account_activity: '账户变动', deposit_fund: '存款', withdraw_fund: '取款',
    record_expense: '记支出', estimate_yield: '收益预估', view_all_account_data: '账户管理',
    update_yield_configuration: '收益配置', settle_yield_cycle: '周期结算',
  };
  const groups = { guest: '登录 / 开户', personal: '个人业务', admin: '管理后台' };
  const nav = $('nav');
  nav.innerHTML = '';
  if (pages.length === 0) {
    nav.innerHTML = '<div class="group">管理后台不支持电视端，请切换为 Web 端</div>';
    return;
  }
  let g = '';
  nav.innerHTML += `<div class="group">${groups[role] || '功能'}</div>`;
  for (const p of pages) {
    if (g !== role) g = role;
    const b = document.createElement('button');
    b.textContent = labels[p];
    b.dataset.page = p;
    b.onclick = () => showPage(p);
    nav.appendChild(b);
  }
}

function showPage(actionId) {
  document.querySelectorAll('.page').forEach(p => p.classList.remove('active'));
  document.querySelectorAll('nav button').forEach(b => b.classList.toggle('active', b.dataset.page === actionId));
  $('page-' + actionId).classList.add('active');
  if (activityTimer) { clearInterval(activityTimer); activityTimer = null; }
  if (actionId === 'view_account_activity') {
    refreshActivity();
    activityTimer = setInterval(refreshActivity, 1000); // 每秒动态跳动
  }
  // 预填归属账户
  const owner = session.session_credential_owner_account;
  if (owner) {
    ['deposit_fund_owner', 'withdraw_fund_owner', 'expense_owner', 'estimate_owner', 'settle_owner'].forEach(id => {
      if ($(id) && !$(id).value) $(id).value = owner;
    });
  }
}

function msg(actionId, text, ok) {
  const el = $('msg-' + actionId);
  if (!el) return;
  el.textContent = text;
  el.className = 'msg ' + (ok ? 'ok' : 'err');
}

// 统一调用：payload 携带会话凭证与端场景（本体标识）
async function call(actionId, params) {
  const payload = {
    ...params,
    session_credential_token: session.session_credential_token,
    access_context_id: contextForAction(actionId),
  };
  const res = await api[actionId](payload);
  if (!res.ok) throw new Error(res.error + (res.rule_id ? `（${res.rule_id}）` : ''));
  return res.data;
}

function fmt(n) { return Number(n).toFixed(5); }

// 业务动作需要账户归属时，确保已指定账户
function assertOwner(owner) {
  if (!owner) throw new Error('请先指定归属账户（登录个人账号或手动填写姓名）');
  return owner;
}

// ---- 业务动作 ----
async function doOpenAccount() {
  try {
    const d = await call('open_account', {
      account_login_name: $('open_account_login_name').value.trim(),
      account_password: $('open_account_password').value,
    });
    msg('open_account', `开户成功：${d.account_login_name}`, true);
  } catch (e) { msg('open_account', e.message, false); }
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
    $('identity').textContent = `个人：${d.account_login_name}`;
    renderNav(); showPage('view_account_activity');
  } catch (e) { msg('login_personal', e.message, false); }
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
    $('identity').textContent = '管理员';
    renderNav(); showPage('view_all_account_data');
  } catch (e) { msg('login_administrator', e.message, false); }
}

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
    msg('view_account_activity', '', true);
    $('msg-view_account_activity').className = 'msg';
  } catch (e) { msg('view_account_activity', e.message, false); }
}

function renderTables(d) {
  const rows = (title, arr, cols) => {
    if (!arr || !arr.length) return '';
    const head = cols.map(c => `<th>${c[1]}</th>`).join('');
    const body = arr.map(r => `<tr>${cols.map(c => `<td>${fmt(r[c[0]])}</td>`).join('')}</tr>`).join('');
    return `<h3 style="font-size:15px;margin-top:24px">${title}</h3><table><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table>`;
  };
  $('activity_tables').innerHTML =
    rows('存款明细', d.deposit_record, [['deposit_record_amount', '存款金额'], ['deposit_record_created_at', '存款时间']]) +
    rows('取款明细', d.withdrawal_record, [['withdrawal_record_amount', '取款金额'], ['withdrawal_record_created_at', '取款时间']]) +
    rows('支出明细', d.expense_record, [['expense_record_amount', '支出金额'], ['expense_record_occurred_at', '支出时间']]) +
    rows('收益结算', d.yield_settlement_record, [['yield_settlement_record_amount', '结算金额'], ['yield_settlement_record_settled_at', '结算时间']]);
}

async function doDeposit() {
  try {
    await call('deposit_fund', {
      deposit_record_owner_account: $('deposit_fund_owner').value.trim(),
      deposit_record_amount: Number($('deposit_fund_amount').value),
    });
    msg('deposit_fund', '存款成功', true); $('deposit_fund_amount').value = '';
  } catch (e) { msg('deposit_fund', e.message, false); }
}
async function doWithdraw() {
  try {
    await call('withdraw_fund', {
      withdrawal_record_owner_account: $('withdraw_fund_owner').value.trim(),
      withdrawal_record_amount: Number($('withdraw_fund_amount').value),
    });
    msg('withdraw_fund', '取款成功', true); $('withdraw_fund_amount').value = '';
  } catch (e) { msg('withdraw_fund', e.message, false); }
}
async function doExpense() {
  try {
    const at = $('expense_occurred_at').value;
    await call('record_expense', {
      expense_record_owner_account: $('expense_owner').value.trim(),
      expense_record_amount: Number($('expense_amount').value),
      ...(at ? { expense_record_occurred_at: new Date(at).toISOString() } : {}),
    });
    msg('record_expense', '支出已记录', true); $('expense_amount').value = '';
  } catch (e) { msg('record_expense', e.message, false); }
}
async function doEstimate() {
  try {
    const owner = $('estimate_owner').value.trim() || session.session_credential_owner_account;
    assertOwner(owner);
    const d = await call('estimate_yield', {
      account_login_name: owner,
      yield_estimation_target_days: Number($('estimate_days').value),
    });
    $('estimate_result').style.display = 'flex';
    $('estimate_cycles').textContent = d.yield_estimation_result_cycle_count;
    $('estimate_extra').textContent = fmt(d.yield_estimation_result_extra_amount);
    msg('estimate_yield', '预估完成（结果不保存）', true);
  } catch (e) { msg('estimate_yield', e.message, false); }
}
async function doConfig() {
  try {
    await call('update_yield_configuration', {
      yield_configuration_cycle_days: Number($('config_cycle_days').value),
      yield_configuration_rate_percent: Number($('config_rate_percent').value),
    });
    msg('update_yield_configuration', '配置已保存，按新配置结算', true);
  } catch (e) { msg('update_yield_configuration', e.message, false); }
}
async function doViewAll() {
  try {
    const d = await call('view_all_account_data', { account_login_name: $('admin_account_name').value.trim() });
    $('admin_account_info').innerHTML = `<div class="stat">
      <div><span>本金总额</span><b>${fmt(d.account.account_principal_total)}</b></div>
      <div><span>累计额外收益</span><b>${fmt(d.account.account_yield_accrued_total)}</b></div>
      <div><span>账户总额</span><b>${fmt(d.activity.account_display_amount)}</b></div></div>`;
    $('admin_principal').value = d.account.account_principal_total;
    $('admin_yield').value = d.account.account_yield_accrued_total;
    msg('view_all_account_data', '已加载个人账户全部信息', true);
  } catch (e) { msg('view_all_account_data', e.message, false); }
}
async function doModifyPrincipal() {
  try {
    await call('modify_account_principal_total', {
      account_login_name: $('admin_account_name').value.trim(),
      account_principal_total: Number($('admin_principal').value),
    });
    msg('admin_ops', '本金已修改', true);
  } catch (e) { msg('admin_ops', e.message, false); }
}
async function doModifyYield() {
  try {
    await call('modify_account_yield', {
      account_login_name: $('admin_account_name').value.trim(),
      account_yield_accrued_total: Number($('admin_yield').value),
    });
    msg('admin_ops', '累计收益已修改', true);
  } catch (e) { msg('admin_ops', e.message, false); }
}
async function doResetPassword() {
  try {
    await call('reset_account_password', {
      account_login_name: $('admin_account_name').value.trim(),
      account_password: $('admin_new_password').value,
    });
    msg('admin_ops', '密码已重置', true); $('admin_new_password').value = '';
  } catch (e) { msg('admin_ops', e.message, false); }
}
async function doSettle() {
  try {
    const d = await call('settle_yield_cycle', {
      yield_configuration_id: 'yield_configuration_global',
      account_login_name: $('settle_owner').value.trim(),
    });
    $('settle_result').style.display = 'flex';
    $('settle_amount').textContent = fmt(d.yield_settlement_record_amount);
    $('settle_index').textContent = d.yield_settlement_record_cycle_index;
    msg('settle_yield_cycle', '周期结算完成，收益已滚入本金', true);
  } catch (e) { msg('settle_yield_cycle', e.message, false); }
}

// TV 遥控器：方向键移动焦点
document.addEventListener('keydown', e => {
  if (deviceMode !== 'tv') return;
  if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) return;
  const focusables = [...document.querySelectorAll('nav button:not([disabled]), .page.active input, .page.active button')];
  const i = focusables.indexOf(document.activeElement);
  const next = e.key === 'ArrowDown' || e.key === 'ArrowRight'
    ? Math.min(i + 1, focusables.length - 1) : Math.max(i - 1, 0);
  if (focusables[next]) { e.preventDefault(); focusables[next].focus(); }
});

$('deviceMode').onchange = e => {
  deviceMode = e.target.value;
  document.body.classList.toggle('tv', deviceMode === 'tv');
  renderNav();
  showPage(currentRole() === 'guest' ? (deviceMode === 'tv' ? 'login_personal' : 'login_personal') : 'view_account_activity');
};

(async function init() {
  $('version').textContent = await api.getOntologyVersion();
  renderNav();
  showPage('login_personal');
})();
