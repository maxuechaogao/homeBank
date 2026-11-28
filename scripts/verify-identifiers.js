/**
 * 一致性校验：扫描源码中使用的本体标识，确认全部来自本体 v1.1.0，无别名/自造
 */
const fs = require('node:fs');
const path = require('node:path');
const onto = require('../src/shared/ontology');

const SRC = path.resolve(__dirname, '../src');
const files = [];
(function walk(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p);
    else if (e.name.endsWith('.js')) files.push(p);
  }
})(SRC);

const allSrc = files.map(f => fs.readFileSync(f, 'utf8')).join('\n');

// 检查服务导出覆盖
const svc = require('../src/main/services');
const missing = [...onto.sets.action].filter(a => !svc.services[a]);
const extra = Object.keys(svc.services).filter(a => !onto.sets.action.has(a));

// 检查本体代理访问（F./A./R./E./ROLE./CTX./P./O.）是否都在本体中
const proxyRefs = [...allSrc.matchAll(/\b(?:F|A|R|E|O|ROLE|CTX|P)\.([a-z][a-z0-9_]*)/g)].map(m => m[1]);
const kindOf = { F: 'field', A: 'action', R: 'rule', E: 'event', O: 'object', ROLE: 'role', CTX: 'context', P: 'permission' };
const invalidProxy = [];
for (const f of files) {
  const src = fs.readFileSync(f, 'utf8');
  for (const [prefix, kind] of Object.entries(kindOf)) {
    for (const m of src.matchAll(new RegExp(`\\b${prefix}\\.([a-z][a-z0-9_]*)`, 'g'))) {
      if (!onto.sets[kind].has(m[1])) invalidProxy.push(`${path.basename(f)}: ${prefix}.${m[1]}`);
    }
  }
}

// 检查数据库列名：从 SQL 中提取列名，比对本体字段集合
const ddl = require('../src/main/database').buildSchema().join('\n');
const columnNames = [...ddl.matchAll(/^\s{2}([a-z][a-z0-9_]*)\s+(?:TEXT|INTEGER|NUMERIC)/gm)].map(m => m[1]);
const invalidColumns = columnNames.filter(c => !onto.sets.field.has(c));

// 裸别名检查（业务代码中不应出现脱前缀的 amount/total/token 作为字段）
const bareAlias = [];
for (const a of ['amount', 'total_amount', 'token', 'password', 'name']) {
  if (new RegExp(`\\b${a}\\b\\s*:`).test(allSrc)) bareAlias.push(a);
}

console.log('=== 一致性校验报告 ===');
console.log('本体版本:', onto.version);
console.log('检查文件数:', files.length);
console.log(`服务覆盖 ${onto.sets.action.size} action:`, missing.length === 0 && extra.length === 0 ? 'OK' : `缺失:${missing} 多余:${extra}`);
console.log('本体代理引用数:', proxyRefs.length, '非法:', invalidProxy.length ? invalidProxy : '无');
console.log('数据库列数:', columnNames.length, '非本体列:', invalidColumns.length ? invalidColumns : '无');
console.log('裸别名:', bareAlias.length ? bareAlias : '无');
const ok = missing.length === 0 && extra.length === 0 && invalidProxy.length === 0 && invalidColumns.length === 0 && bareAlias.length === 0;
console.log('结论:', ok ? '全部一致，无偏差' : '存在偏差');
if (!ok) process.exitCode = 1;
