/**
 * 权限与会话层（批次 5）
 * 权限判定完全来自本体 permission_model.matrix；默认拒绝（default_permission_effect: deny）
 * 会话凭证标识来自本体：session_credential / session_credential_token
 */
const crypto = require('node:crypto');
const onto = require('../shared/ontology');

let getDb = null;
function bindDatabase(fn) { getDb = fn; }

function issueSession(ownerRole, ownerAccount) {
  onto.assertId('role', ownerRole);
  if (ownerAccount) onto.assertId('object', 'account');
  const token = crypto.randomBytes(32).toString('hex');
  const createdAt = new Date().toISOString();
  const db = getDb();
  const sql = onto.ontology.permission_model && `
    INSERT INTO session_credential (
      session_credential_token, session_credential_owner_role,
      session_credential_owner_account, session_credential_created_at
    ) VALUES (?, ?, ?, ?)`;
  db.exec(sql, [token, ownerRole, ownerAccount || null, createdAt]);
  return {
    session_credential_token: token,
    session_credential_owner_role: ownerRole,
    session_credential_owner_account: ownerAccount || null,
    session_credential_created_at: createdAt,
  };
}

function resolveSession(sessionToken) {
  if (!sessionToken) return { role: onto.ROLE.role_unauthenticated_visitor, account: null, valid: false };
  const db = getDb();
  const row = db.prepare(`SELECT session_credential_owner_role, session_credential_owner_account
    FROM session_credential WHERE session_credential_token = ?`).get(sessionToken);
  if (!row) return { role: onto.ROLE.role_unauthenticated_visitor, account: null, valid: false };
  return {
    role: row.session_credential_owner_role,
    account: row.session_credential_owner_account,
    valid: true,
  };
}

/**
 * 权限判定：role × context × action → allow/deny（来自本体）
 * 默认拒绝；显式 deny 优先。
 */
function authorize(sessionToken, contextId, actionId) {
  onto.assertId('context', contextId);
  onto.assertId('action', actionId);
  const session = resolveSession(sessionToken);
  const role = session.role;
  const matrix = onto.permissionsFor(role, contextId, actionId);
  const explicitDeny = matrix.some(p => p.effect === 'deny');
  const allowed = matrix.some(p => p.effect === 'allow') && !explicitDeny;
  return { allowed, role, account: session.account, valid: session.valid, contextId, actionId };
}

function requireAuth(sessionToken, contextId, actionId) {
  const decision = authorize(sessionToken, contextId, actionId);
  if (!decision.allowed) {
    const err = new Error(`权限拒绝：${decision.role} 在 ${contextId} 执行 ${actionId}`);
    err.code = 'PERMISSION_DENIED';
    err.decision = decision;
    throw err;
  }
  return decision;
}

module.exports = { bindDatabase, issueSession, resolveSession, authorize, requireAuth };
