// Run with node docs/ui-concepts/glass/build.cjs. The artifact has no network or runtime dependencies.
const { buildSync } = require('esbuild');
const { readFileSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');
const script = buildSync({
  absWorkingDir: __dirname, entryPoints: ['main.tsx'], bundle: true,
  write: false, jsx: 'automatic', minify: true, target: 'chrome110',
  define: { 'process.env.NODE_ENV': '"production"' },
}).outputFiles[0].text;

const styles = readFileSync(join(__dirname, 'glass.css'), 'utf8')
  .replace(/url\((\w+\.png)\)/g, (_, file) =>
    'url(data:image/png;base64,' + readFileSync(join(__dirname, file)).toString('base64') + ')');

const html = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; script-src 'unsafe-inline'; style-src 'unsafe-inline'">
<title>墨境 InkScene · 拟态玻璃体验</title>
<style>${styles}</style>
</head>
<body>
<div id="root"></div>
<script>${script.replace(/<\/script/gi, '<\\/script')}</script>
</body>
</html>`;
writeFileSync(join(__dirname, '../../../墨境·拟态玻璃 Demo.html'), html);
