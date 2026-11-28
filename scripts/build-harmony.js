/**
 * 构建鸿蒙 HAP 用的 Web 资源包
 * 复用已验证的 mobile/www（渲染层 + 本体数据 + 浏览器版业务 API），
 * 原样拷进鸿蒙工程的 rawfile 目录，供 ArkTS 的 Web 组件加载。
 *
 * 用法：node scripts/build-harmony.js
 * 产物：harmony/entry/src/main/resources/rawfile/*
 */
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const WWW = path.join(ROOT, 'mobile', 'www');
const RAWFILE = path.join(ROOT, 'harmony', 'entry', 'src', 'main', 'resources', 'rawfile');

if (!fs.existsSync(WWW)) {
  console.error('找不到 mobile/www，请先运行：node scripts/build-mobile.js');
  process.exit(1);
}

// 先确保移动端 Web 包是最新的（含本体 v1.5.0）
require('node:child_process').execFileSync(process.execPath, [path.join(__dirname, 'build-mobile.js')], {
  cwd: ROOT,
  stdio: 'inherit',
});

fs.mkdirSync(RAWFILE, { recursive: true });

// 清空旧 rawfile 内容
for (const name of fs.readdirSync(RAWFILE)) {
  fs.rmSync(path.join(RAWFILE, name), { recursive: true, force: true });
}

// 拷贝全部 Web 资源
for (const name of fs.readdirSync(WWW)) {
  const src = path.join(WWW, name);
  if (fs.statSync(src).isFile()) {
    fs.copyFileSync(src, path.join(RAWFILE, name));
  }
}

const files = fs.readdirSync(RAWFILE);
console.log(`\n鸿蒙 Web 资源已同步到：${RAWFILE}`);
console.log(`文件数：${files.length}`);
console.log(files.map(f => '  - ' + f).join('\n'));
console.log('\n下一步：用 DevEco Studio 打开 harmony 目录 → 登录华为账号自动签名 → 运行到鸿蒙手机。');
