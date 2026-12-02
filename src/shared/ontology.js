/**
 * 本体单一来源加载器
 * 所有业务标识从本体 YAML 派生；提供 assert* 方法用于运行时校验，
 * 任何不在本体中的标识都会被拒绝（铁律：禁止别名/自造名称）。
 */
const fs = require('node:fs');
const path = require('node:path');
const yaml = require('js-yaml');

const ONTOLOGY_PATH = path.resolve(__dirname, '../../docs/家庭银行系统-本体模型.yaml');

function loadOntology() {
  const raw = fs.readFileSync(ONTOLOGY_PATH, 'utf8');
  const doc = yaml.load(raw);
  if (!doc || !doc.ontology_metadata) throw new Error('本体文件无效');
  return doc;
}

const ontology = loadOntology();

// 建立标识集合
const sets = {
  object: new Set(ontology.object_model.map(o => o.object_id)),
  field: new Set(ontology.object_model.flatMap(o => [...(o.fields || []), ...(o.derived_fields || [])]).map(f => f.field_id)),
  action: new Set(ontology.behavior_model.map(a => a.action_id)),
  rule: new Set(ontology.rule_model.constraints.map(r => r.rule_id)),
  state: new Set(ontology.rule_model.state_machines.flatMap(m => m.states)),
  transition: new Set(ontology.rule_model.state_machines.flatMap(m => m.transitions.map(t => t.transition_id))),
  event: new Set(ontology.event_model.map(e => e.event_id)),
  role: new Set(ontology.permission_model.roles.map(r => r.role_id)),
  context: new Set(ontology.permission_model.access_contexts.map(c => c.access_context_id)),
  permission: new Set(ontology.permission_model.matrix.map(p => p.permission_id)),
  scenario: new Set(ontology.scenario_model.map(s => s.scenario_id)),
};

function assertId(kind, value) {
  if (!sets[kind]) throw new Error(`未知标识类别: ${kind}`);
  if (!sets[kind].has(value)) throw new Error(`标识不在本体中 [${kind}]: ${value}`);
  return value;
}

// 派生便捷访问器：字段按本体 field_id 取值
const F = new Proxy({}, { get: (_, prop) => assertId('field', prop) });
const A = new Proxy({}, { get: (_, prop) => assertId('action', prop) });
const R = new Proxy({}, { get: (_, prop) => assertId('rule', prop) });
const E = new Proxy({}, { get: (_, prop) => assertId('event', prop) });
const O = new Proxy({}, { get: (_, prop) => assertId('object', prop) });
const ROLE = new Proxy({}, { get: (_, prop) => assertId('role', prop) });
const CTX = new Proxy({}, { get: (_, prop) => assertId('context', prop) });
const P = new Proxy({}, { get: (_, prop) => assertId('permission', prop) });

function getObject(objectId) {
  assertId('object', objectId);
  return ontology.object_model.find(o => o.object_id === objectId);
}

function getField(fieldId) {
  assertId('field', fieldId);
  for (const o of ontology.object_model) {
    const f = [...(o.fields || []), ...(o.derived_fields || [])].find(f => f.field_id === fieldId);
    if (f) return { ...f, objectId: o.object_id };
  }
  throw new Error(`字段未找到: ${fieldId}`);
}

function getAction(actionId) {
  assertId('action', actionId);
  return ontology.behavior_model.find(a => a.action_id === actionId);
}

function getRule(ruleId) {
  assertId('rule', ruleId);
  return ontology.rule_model.constraints.find(r => r.rule_id === ruleId);
}

function getEvent(eventId) {
  assertId('event', eventId);
  return ontology.event_model.find(e => e.event_id === eventId);
}

function getPermission(permissionId) {
  assertId('permission', permissionId);
  return ontology.permission_model.matrix.find(p => p.permission_id === permissionId);
}

function permissionsFor(roleId, contextId, actionId) {
  assertId('role', roleId);
  assertId('context', contextId);
  assertId('action', actionId);
  return ontology.permission_model.matrix.filter(p =>
    p.role_id === roleId && p.access_context_id === contextId && p.action_id === actionId
  );
}

module.exports = {
  ontology, ONTOLOGY_PATH, sets, assertId,
  F, A, R, E, O, ROLE, CTX, P,
  getObject, getField, getAction, getRule, getEvent, getPermission, permissionsFor,
  version: ontology.ontology_metadata.ontology_version,
};
