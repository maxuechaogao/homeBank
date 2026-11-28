/**
 * 数据库层（批次 1）
 * 表名 = 本体 object_id；列名 = 本体 field_id；类型/约束从本体 type / required / min_value 派生
 * 使用 Node 内置 node:sqlite（Electron 内置 Node 22+），无原生编译依赖
 */
const path = require('node:path');
const fs = require('node:fs');
const { DatabaseSync } = require('node:sqlite');
const onto = require('../shared/ontology');

// node:sqlite 的 exec() 不接受参数绑定；此处统一兼容 exec(sql, params) → prepare().run()
const _originalExec = DatabaseSync.prototype.exec;
DatabaseSync.prototype.exec = function (sql, params) {
  if (params !== undefined) return this.prepare(sql).run(...params);
  return _originalExec.call(this, sql);
};

const DATA_DIR = path.resolve(__dirname, '../../data');
const DB_PATH = path.join(DATA_DIR, 'family-bank.db');

// 本体类型 → SQLite 类型（与批次 1 映射规则一致）
function sqliteType(type) {
  if (type === 'decimal_18_5' || type === 'percentage') return 'NUMERIC';
  if (type === 'integer') return 'INTEGER';
  if (type === 'datetime' || type === 'string' || type === 'string_hash' || type === 'identifier' || String(type).startsWith('ref(')) return 'TEXT';
  throw new Error(`本体类型未映射: ${type}`);
}

// 由本体字段约束生成 CHECK 片段
function checkClause(field) {
  const parts = [];
  if (field.min_value !== undefined) {
    parts.push(`${field.field_id} ${field.exclusive_min ? '>' : '>='} ${field.min_value}`);
  }
  if (field.max_value !== undefined) parts.push(`${field.field_id} <= ${field.max_value}`);
  return parts;
}

// 主键派生：本体唯一字段（account 用 account_login_name，其余用 *_id / *_token）
function primaryKeyOf(objectId) {
  const obj = onto.getObject(objectId);
  const fields = obj.fields || [];
  if (objectId === 'account') return 'account_login_name';
  const idField = fields.find(f => f.unique && (f.field_id.endsWith('_id') || f.field_id.endsWith('_token')));
  return idField ? idField.field_id : null;
}

function buildSchema() {
  const statements = [];
  // 本体中 persistence 非 false 的对象
  const objects = onto.ontology.object_model.filter(o => o.persistence !== false);
  for (const obj of objects) {
    const cols = [];
    const tableChecks = [];
    for (const f of (obj.fields || [])) {
      const type = sqliteType(f.type);
      const notNull = f.required ? ' NOT NULL' : '';
      const unique = f.unique ? ' UNIQUE' : '';
      const checks = checkClause(f);
      // ref(role_id) / ref(event_id) 为标识字符串，枚举 CHECK 由本体集合派生
      if (String(f.type) === 'ref(role_id)') {
        checks.push(`${f.field_id} IN (${[...onto.sets.role].map(x => `'${x}'`).join(',')})`);
      }
      if (String(f.type).startsWith('ref(yield_cycle_state')) {
        checks.push(`${f.field_id} IN (${[...onto.sets.state].map(x => `'${x}'`).join(',')})`);
      }
      let col = `  ${f.field_id} ${type}${notNull}${unique}`;
      if (checks.length) col += ` CHECK (${checks.join(' AND ')})`;
      cols.push(col);
      if (checks.length > 1) tableChecks.push(...checks);
    }
    const pk = primaryKeyOf(obj.object_id);
    if (pk) cols.push(`  PRIMARY KEY (${pk})`);

    // 外键：ref(account) / ref(yield_configuration)
    for (const f of (obj.fields || [])) {
      if (f.type === 'ref(account)') {
        cols.push(`  FOREIGN KEY (${f.field_id}) REFERENCES account(account_login_name)`);
      } else if (f.type === 'ref(yield_configuration)') {
        cols.push(`  FOREIGN KEY (${f.field_id}) REFERENCES yield_configuration(yield_configuration_id)`);
      }
    }
    statements.push(`CREATE TABLE IF NOT EXISTS ${obj.object_id} (\n${cols.join(',\n')}\n);`);
  }
  return statements;
}

function openDatabase() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const db = new DatabaseSync(DB_PATH);
  db.exec('PRAGMA foreign_keys = ON;');
  return db;
}

function initialize(db) {
  const ddl = buildSchema();
  for (const sql of ddl) db.exec(sql);
  // 本体已删除的对象：清理旧库中的遗留表（幂等，新库无此表不影响）
  // 本体 v1.4.0 移除 expense_record（原"记支出"独立功能）
  const tableNames = db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table'`).all().map(r => r.name);
  const ontologyTables = new Set(onto.ontology.object_model
    .filter(o => o.persistence !== false).map(o => o.object_id));
  for (const name of tableNames) {
    if (!ontologyTables.has(name)) { db.exec(`DROP TABLE IF EXISTS "${name}"`); }
  }
  // 本体新增字段：旧库自动补列（幂等）。新字段一律可空，历史数据保持 NULL。
  for (const obj of onto.ontology.object_model.filter(o => o.persistence !== false)) {
    const existing = db.prepare(`PRAGMA table_info(${obj.object_id})`).all().map(r => r.name);
    for (const f of (obj.fields || [])) {
      if (!existing.includes(f.field_id)) {
        db.exec(`ALTER TABLE ${obj.object_id} ADD COLUMN ${f.field_id} ${sqliteType(f.type)}`);
      }
    }
  }
  seedSingletons(db);
  return ddl;
}

// 本体描述 yield_configuration / administrator_credential 为全局配置：单行固定标识
function seedSingletons(db) {
  const ycId = 'yield_configuration_global';
  db.exec(`INSERT OR IGNORE INTO yield_configuration (
    yield_configuration_id, yield_configuration_cycle_days,
    yield_configuration_rate_percent, yield_configuration_updated_at
  ) VALUES (?, 3, 10, ?)`, [ycId, new Date().toISOString()]);

  const acId = 'administrator_credential_global';
  db.exec(`INSERT OR IGNORE INTO administrator_credential (
    administrator_credential_id, administrator_credential_password,
    administrator_credential_failed_attempt_count
  ) VALUES (?, ?, 0)`, [acId, hashPassword('000000')]);
}

// 密码哈希：salt:hash（使用内置 crypto）
const crypto = require('node:crypto');
function hashPassword(plain) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(String(plain), salt, 64).toString('hex');
  return `${salt}:${hash}`;
}
function verifyPassword(plain, stored) {
  if (!stored || !stored.includes(':')) return false;
  const [salt, hash] = stored.split(':');
  const calc = crypto.scryptSync(String(plain), salt, 64).toString('hex');
  try { return crypto.timingSafeEqual(Buffer.from(hash, 'hex'), Buffer.from(calc, 'hex')); }
  catch { return false; }
}

module.exports = {
  DATA_DIR, DB_PATH,
  sqliteType, buildSchema, primaryKeyOf, openDatabase, initialize,
  hashPassword, verifyPassword,
};
