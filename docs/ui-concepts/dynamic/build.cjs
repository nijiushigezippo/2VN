// node docs/ui-concepts/dynamic/build.cjs
const { buildSync } = require('esbuild');
const { readFileSync, writeFileSync } = require('node:fs');
const { resolve } = require('node:path');
const path = name => resolve(__dirname,name);
const image = file => 'data:image/png;base64,'+readFileSync(path(file)).toString('base64');
const assets = { rain:image('../glass/rain.png') };
for(const name of ['alley','radio','stag','violin','oasis','snow']) assets[name] = image(name+'.png');

const script = buildSync({
  absWorkingDir:__dirname,entryPoints:['main.tsx'],bundle:true,write:false,jsx:'automatic',
  minify:true,target:'chrome110',define:{'process.env.NODE_ENV':'"production"'}
}).outputFiles[0].text;

const common = readFileSync(path('../glass/glass.css'),'utf8')
  .replace('url(covers.png)','url('+image('../glass/covers.png')+')')
  .replace(/url\((day|night|rain)\.png\)/g,'none');
const style = common + '\n' + readFileSync(path('layout.css'),'utf8');

const html = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data: blob:; script-src 'unsafe-inline'; style-src 'unsafe-inline'">
<title>墨境 InkScene · 动态书库</title>
<style>${style}</style>
</head>
<body>
<div id="root"></div>
<script>const gallery=${JSON.stringify(assets)};</script>
<script>${script.replace(/<\/script/gi,'<\\/script')}</script>
</body>
</html>`;
writeFileSync(path('../../../墨境·动态书库 Demo.html'),html);
