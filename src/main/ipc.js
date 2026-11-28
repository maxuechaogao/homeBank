/**
 * 接口层（批次 2）：14 个 IPC 通道 = 本体 14 个 action_id
 * 入参/出参使用本体 field_id；权限标识来自本体 permission_model
 */
const { ipcMain } = require('electron');
const onto = require('../shared/ontology');
const auth = require('./auth');
const svc = require('./services');
const sync = require('./git-sync');

// context 由调用方按端传入（本体 access_context_id）
const CONTEXTS = {
  personal_web: onto.CTX.access_context_personal_web,
  personal_tv: onto.CTX.access_context_personal_tv,
  admin_web: onto.CTX.access_context_admin_web,
};

function register(db) {
  svc.init(db);

  for (const actionId of onto.sets.action) {
    ipcMain.handle(actionId, async (event, payload = {}) => {
      const { session_credential_token, access_context_id, ...params } = payload;
      const ctx = CONTEXTS[access_context_id] || CONTEXTS.personal_web;
      try {
        // 权限判定：未登录操作用访客角色，其余按会话角色
        const decision = auth.requireAuth(session_credential_token, ctx, actionId);
        const result = svc.services[actionId](params);

        // 数据变更后提交 Git（无服务端，Git 传递）
        const mutating = !['view_account_activity', 'view_yield_configuration', 'estimate_yield', 'view_all_account_data'].includes(actionId);
        if (mutating) sync.commitData(`${actionId}: ${new Date().toISOString()}`);

        return { ok: true, data: result, permission_id: decision.role };
      } catch (e) {
        return { ok: false, error: e.message, code: e.code, rule_id: e.ruleId };
      }
    });
  }
}

module.exports = { register, CONTEXTS };
