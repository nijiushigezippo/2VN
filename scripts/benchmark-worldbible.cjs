const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { buildSync } = require('esbuild');
const Module = require('node:module');
const root = path.resolve(__dirname, '..');
const directory = path.join(root, '.task', 'worldbible');
fs.mkdirSync(directory, { recursive: true });

function bundle(contents, extra = {}) {
  return buildSync({ stdin: { resolveDir: root, contents }, write: false, loader: { '.png': 'dataurl' },
    bundle: true, format: 'cjs', platform: 'node', ...extra }).outputFiles[0].text;
}

async function offline() {
  const filename = path.join(directory, 'benchmark-in-memory.cjs');
  const runtime = new Module(filename);
  runtime._compile(bundle("export * from './tests/worldbible/benchmark';"), filename);
  const recording = JSON.parse(fs.readFileSync(path.join(root, 'tests/evaluation/recordings/night-shift.json'), 'utf8'));
  const report = await runtime.exports.offlineWorldBenchmark(recording);
  const output = path.join(directory, 'offline-ab.json');
  fs.writeFileSync(output, JSON.stringify(report, null, 2) + '\n');
  console.log(output);
  console.log(JSON.stringify(report.targeted, null, 2));
}

function live() {
  const native = fs.mkdtempSync(path.join(directory, 'live-'));
  const entry = path.join(native, 'native-benchmark.cjs');
  const output = path.join(native, 'live-ab.json');
  const profile = path.join(native, 'electron-profile');
  fs.mkdirSync(profile);
  const userProfile = process.env.APPDATA && path.join(process.env.APPDATA, 'inkscene');
  const encryptionState = userProfile && path.join(userProfile, 'Local State');
  if (encryptionState && fs.existsSync(encryptionState)) fs.copyFileSync(encryptionState, path.join(profile, 'Local State'));
  fs.writeFileSync(entry, bundle(`
    import { app } from 'electron';
    import fs from 'node:fs';
    import path from 'node:path';
    import { loadSettings, resolveTextKey } from './src/main/settings';
    import { liveWorldBenchmark } from './tests/worldbible/benchmark';
    app.setPath('userData', ${JSON.stringify(profile)});
    let phase = '初始化 Electron';
    app.whenReady().then(async () => {
      const source = path.join(process.env.APPDATA || app.getPath('appData'), 'inkscene');
      phase = '检查桌面文本模型配置';
      if (!fs.existsSync(path.join(source, 'settings.json'))) throw Error('缺少桌面文本模型配置');
      let settings, key;
      try {
        app.setPath('userData', source);
        phase = '读取本地加密模型凭据';
        ({ settings } = await loadSettings());
        key = process.env.INKSCENE_QUALITY_API_KEY || await resolveTextKey(settings);
      } finally { app.setPath('userData', ${JSON.stringify(profile)}); }
      phase = '验证模型与凭据可用';
      if (!settings.textProvider.model || !key) throw Error('缺少可用于本次评测的本地文本模型凭据');
      phase = '执行预算限制下的真实 A/B';
      const report = await liveWorldBenchmark(settings.textProvider, key);
      fs.writeFileSync(${JSON.stringify(output)}, JSON.stringify(report, null, 2) + '\\n', 'utf8');
      app.exit(0);
    }).catch(error => {
      const safe = typeof error.message === 'string' && ['无法解密已保存的 API Key', '本地设置文件损坏', '缺少可用于本次评测', '缺少桌面文本模型']
        .find(label => error.message.includes(label));
      fs.writeFileSync(${JSON.stringify(output)}, JSON.stringify({ mode: 'real-text-model', failure: '真实文本测量未完成', phase, safe, errorType: error.name }), 'utf8');
      app.exit(1);
    });`, { external: ['electron'] }));
  const child = spawn(require('electron'), [entry], { cwd: root, windowsHide: true, stdio: 'ignore' });
  child.once('error', error => { console.error(error.message); process.exitCode = 1; });
  child.once('exit', code => {
    if (encryptionState) fs.rmSync(path.join(profile, 'Local State'), { force: true });
    console.log(output);
    if (fs.existsSync(output)) console.log(fs.readFileSync(output, 'utf8'));
    process.exitCode = code === 0 ? 0 : 1;
  });
}

if (process.argv[2] === '--live-local') live();
else offline().catch(error => { console.error(error.message); process.exitCode = 1; });
