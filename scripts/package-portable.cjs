// Always package a fresh build. Never archive an installed copy or its Data folder.
const fs = require('node:fs');
const path = require('node:path');
const { pipeline } = require('node:stream/promises');
const archiver = require('archiver');
const { build, Platform, Arch } = require('electron-builder');
const manifest = require('../package.json');
const root = path.resolve(__dirname, '..');
const name = '2VN-Portable-' + manifest.version + '-win-x64.zip';
const required = [
  manifest.build.productName + '.exe', 'resources/app.asar',
  'resources/app.asar.unpacked/dist-electron/storage-worker.cjs',
  'resources/renpy-fonts/NotoSansCJKsc-Regular.otf', 'resources/renpy-fonts/NotoSansCJK-OFL.txt',
  'resources/renpy-fonts/NotoSerifSC-VF.ttf', 'resources/renpy-fonts/NotoSerifSC-OFL.txt',
  'resources/portrait-matting/worker.py',
  'resources/selfie/selfie_segmentation.js','resources/selfie/selfie_segmentation.binarypb',
  'resources/selfie/selfie_segmentation.tflite','resources/selfie/selfie_segmentation_solution_wasm_bin.wasm',
  'resources/selfie/selfie_segmentation_solution_simd_wasm_bin.wasm','resources/licenses/mediapipe-apache-2.0.txt',
  ...['LICENSE.txt', 'renpy.py', 'renpy.exe', 'renpy/vc_version.py', 'renpy/common/00start.rpy',
    'lib/py3-windows-x86_64/python.exe', 'lib/py3-windows-x86_64/libpython3.12.dll',
    'lib/py3-windows-x86_64/librenpython.dll', 'lib/python3.12/encodings/__init__.pyc',
    'gui/game/gui.rpy', 'launcher/game/distribute.rpy'].map(f => 'resources/renpy-sdk/' + f)
];

function include(file) {
  if (/^resources\/renpy-sdk\/(?:.*\/)?(?:log\.txt|traceback\.txt|errors\.txt)$/i.test(file)) return false;
  if (/^(Data\/|resources\/portable\.flag$)|\.(2vn|inkscene|save|log)$|(^|\/)(credentials\.json|settings\.json|recent-projects\.json|persistent|log\.txt|traceback\.txt|errors\.txt)$/i.test(file))
    throw Error('发现非发行文件 ' + file);
  if (!file.startsWith('resources/renpy-sdk/')) return true;
  const sdk = file.slice('resources/renpy-sdk/'.length);
  return /^(LICENSE\.txt$|renpy\.(exe|py)$|(gui|renpy|launcher|sdk-fonts|lib\/py3-windows-x86_64|lib\/python3\.12)\/)/.test(sdk)
    && !/(^|\/)(cache|saves|__pycache__)\//i.test(sdk);
}

async function main() {
  process.chdir(root);
  const base = path.join(root, '.task');
  fs.mkdirSync(base, { recursive: true });
  const stage = fs.mkdtempSync(path.join(base, 'portable-build-'));
  try {
    await build({targets: Platform.WINDOWS.createTarget('dir', Arch.x64),
      config: { directories: { output: stage } }});
    const app = path.join(stage, 'win-unpacked');
    const files = [];
    function walk(dir) {
      for (const entry of fs.readdirSync(dir, {withFileTypes:true})) {
        const full = path.join(dir, entry.name);
        if (entry.isSymbolicLink()) throw Error('不支持发行目录内的链接 ' + full);
        if (entry.isDirectory()) { walk(full); continue; }
        const file = path.relative(app, full).split(path.sep).join('/');
        if (include(file)) files.push(file);
      }
    }
    walk(app);
    for (const file of required) {
      if (!files.includes(file) || !fs.statSync(path.join(app, file)).size) throw Error('缺少便携版必需文件 ' + file);
    }
    const zip = archiver('zip', {zlib:{level:6}});
    zip.on('warning', err => zip.destroy(err));
    const output = path.join(stage, name);
    const done = pipeline(zip, fs.createWriteStream(output, {flags:'wx'}));
    zip.append('2VN Portable ' + manifest.version + '\r\n', {name:'2VN/resources/portable.flag'});
    const guide = fs.readFileSync(path.join(root, 'resources/portable-guide.txt'), 'utf8');
    zip.append('\uFEFF' + guide.replace(/\r?\n/g, '\r\n'), {name:'2VN/使用说明.txt'});
    for (const file of files) zip.file(path.join(app, file), {name:'2VN/' + file});
    await Promise.all([zip.finalize(), done]);
    const release = path.join(root, 'release');
    fs.mkdirSync(release, {recursive:true});
    fs.renameSync(output, path.join(release, name));
    console.log('便携版已生成', path.join(release, name), files.length + 2, 'files');
  } finally {
    if (path.dirname(stage) === base && !fs.lstatSync(stage).isSymbolicLink())
      fs.rmSync(stage, {recursive:true, force:true, maxRetries:3});
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
