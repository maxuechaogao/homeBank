/**
 * 构建华为手机浏览器 Web 包：渲染层 + 本体数据 + 浏览器版业务 API
 * 产物：mobile/www（Capacitor webDir）
 */
const fs = require('node:fs');
const path = require('node:path');
const yaml = require('js-yaml');

const ROOT = path.resolve(__dirname, '..');
const SRC = path.join(ROOT, 'src', 'renderer');
const MOBILE = path.join(ROOT, 'mobile');
const WWW = path.join(MOBILE, 'www');
const ONTOLOGY_PATH = path.resolve(ROOT, 'docs', '家庭银行系统-本体模型.yaml');

fs.mkdirSync(WWW, { recursive: true });

const ontology = yaml.load(fs.readFileSync(ONTOLOGY_PATH, 'utf8'));
fs.writeFileSync(
  path.join(WWW, 'ontology-data.js'),
  `window.FAMILY_BANK_ONTOLOGY = ${JSON.stringify(ontology)};\n`,
  'utf8',
);

for (const name of ['styles.css', 'renderer.js']) {
  fs.copyFileSync(path.join(SRC, name), path.join(WWW, name));
}
for (const name of ['browser-api.js', 'mobile.css', 'manifest.webmanifest', 'sw.js', 'pwa-icon-192.png', 'pwa-icon-512.png']) {
  fs.copyFileSync(path.join(__dirname, 'mobile', name), path.join(WWW, name));
}

let html = fs.readFileSync(path.join(SRC, 'index.html'), 'utf8');
html = html.replace(
  '<meta name="viewport" content="width=device-width, initial-scale=1.0">',
  '<meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover">\n' +
  '  <meta name="theme-color" content="#2f6df6">\n' +
  '  <meta name="apple-mobile-web-app-capable" content="yes">\n' +
  '  <meta name="mobile-web-app-capable" content="yes">\n' +
  '  <link rel="manifest" href="manifest.webmanifest">\n' +
  '  <link rel="apple-touch-icon" href="pwa-icon-192.png">',
);
html = html.replace('</head>', '  <link rel="stylesheet" href="mobile.css">\n</head>');
html = html.replace(
  '<script src="renderer.js"></script>',
  '<script src="ontology-data.js"></script>\n<script src="browser-api.js"></script>\n<script src="renderer.js"></script>\n' +
  '  <script>\n' +
  '    if ("serviceWorker" in navigator) {\n' +
  '      window.addEventListener("load", () => navigator.serviceWorker.register("sw.js").catch(() => {}));\n' +
  '    }\n' +
  '  </script>',
);
fs.writeFileSync(path.join(WWW, 'index.html'), html, 'utf8');

console.log(`移动端 Web 包已生成：${WWW}`);
console.log(`本体版本：${ontology.ontology_metadata.ontology_version}`);
