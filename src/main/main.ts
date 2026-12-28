import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { APP_NAME } from '../shared/constants';
import { appIcon } from './brand';
import { initPortableProfile } from './portable-profile';
import { protocol } from 'electron';
import { enableMedia, mediaRecord } from './media-store';
import { configureStorageWorker } from './storage-bridge';
import { app, BrowserWindow, ipcMain, session, dialog, nativeImage } from 'electron';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { registerIpcHandlers } from './ipc-handlers';
import { createPortraitMattingRunner } from './portrait-matting';
import { validPortraitCutout } from './portrait-layout';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// Chromium's DirectComposition surface can cover a native Ren'Py child HWND
// even when hit testing, frame delivery and z-order all look correct.
// Without DirectComposition the GPU compositor can still paint over the child
// on a cold start. Use software compositing for the Windows shell only.
// The embedded Ren'Py process retains its own hardware-accelerated GL renderer.
if (process.platform === 'win32') {
  app.commandLine.appendSwitch('disable-direct-composition');
  app.commandLine.appendSwitch('disable-gpu-compositing');
}

const isDev = !app.isPackaged;
// Keep desktop upgrades on the existing profile, including Chromium storage,
// the shelf, encrypted keys, checkpoints and the Ren'Py workspace.
try {
  const testDir = process.env.INKSCENE_TEST_USER_DATA;
  const profile = !testDir && app.isPackaged && initPortableProfile(process.execPath);
  if (profile) {
    for (const key of ['userData', 'sessionData', 'logs', 'crashDumps'] as const) app.setPath(key, profile[key]);
  } else {
    const legacy = path.join(app.getPath('appData'), 'inkscene');
    const directory = testDir ? path.resolve(testDir) : existsSync(legacy) ? legacy : undefined;
    if (directory) {
      app.setPath('userData', directory);
      app.setPath('sessionData', directory);
    }
  }
} catch {
  dialog.showErrorBox('2VN 无法启动', '无法访问用户数据目录。便携版请完整解压到有写入权限的短路径，检查磁盘空间后重试。');
  app.exit(1);
}

protocol.registerSchemesAsPrivileged([{ scheme: 'inkasset',
  privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } }]);
let mainWindow: BrowserWindow | null = null;

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 800,
    minHeight: 600,
    backgroundColor: '#f8f7f3',
    ...(process.platform === 'win32' ? {
      titleBarStyle: 'hidden' as const,
      titleBarOverlay: { color: '#00000000', symbolColor: '#233835', height: 48 }
    } : {}),
    title: APP_NAME,
    icon: nativeImage.createFromBuffer(appIcon),
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      // Live Ren'Py supplies the position while the existing queue runs in this renderer.
      backgroundThrottling: false,
      allowRunningInsecureContent: false
    }
  });
  mainWindow.setMenuBarVisibility(false);
  if (process.platform === 'win32') mainWindow.removeMenu();

  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  mainWindow.webContents.on('will-prevent-unload', event => {
    const discard=process.env.INKSCENE_TEST_USER_DATA || dialog.showMessageBoxSync(mainWindow!,{type:'question',buttons:['继续编辑','放弃更改并退出'],defaultId:0,cancelId:0,message:'项目有未保存的更改',detail:'保存项目后，原文、图片和阅读进度才能在下次打开时恢复。'})===1;
    if(discard) event.preventDefault();
  });
  mainWindow.webContents.on('will-navigate', (e) => {
    e.preventDefault();
  });

  if (isDev && process.env.VITE_DEV_SERVER_URL) {
    mainWindow.loadURL(process.env.VITE_DEV_SERVER_URL);
  } else {
    mainWindow.loadFile(path.join(__dirname, '../dist/index.html'));
  }

  mainWindow.on('closed', () => { mainWindow = null; });
}

app.whenReady().then(() => {
  enableMedia();
  configureStorageWorker(path.join(__dirname.replace(/app[.]asar(?=[\\/])/, 'app.asar.unpacked'), 'storage-worker.cjs'), path.join(app.getPath('userData'),'image-fingerprints-v1.json'));
  const selfieRoot=app.isPackaged ? path.join(process.resourcesPath,'selfie') :
    path.join(app.getAppPath(),'node_modules','@mediapipe','selfie_segmentation');
  protocol.handle('inkasset', async request => {
    const match=/^inkasset:\/\/selfie\/(selfie_segmentation(?:_landscape|_solution_(?:simd_)?wasm_bin)?\.(js|wasm|binarypb|tflite|data))$/.exec(request.url);
    if (match && request.method==='GET') {
      const bytes=await readFile(path.join(selfieRoot,match[1])).catch(()=>null);
      const type=match[2]==='js' ? 'text/javascript' : match[2]==='wasm' ? 'application/wasm' : 'application/octet-stream';
      return bytes ? new Response(new Uint8Array(bytes),{headers:{'Content-Type':type,'Access-Control-Allow-Origin':'*'}}) :
        new Response(null,{status:404});
    }
    const record = mediaRecord(request.url);
    if (!record || request.method !== 'GET') return new Response(null, {status:404});
    return new Response(new Uint8Array(new Uint8Array(record.bytes)), { headers: {
      'Content-Type': record.mime, 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store'
    } });
  });
  const devOrigin = process.env.VITE_DEV_SERVER_URL ? new URL(process.env.VITE_DEV_SERVER_URL).origin : '';
  session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
    const connect = devOrigin ? `${devOrigin} ${devOrigin.replace(/^http/, 'ws')}` : '';
    callback({responseHeaders:{...details.responseHeaders,'Content-Security-Policy':[
      `default-src 'self'; script-src 'self' 'wasm-unsafe-eval' inkasset://selfie${devOrigin ? " 'unsafe-eval'" : ''}; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: inkasset:; worker-src 'self' blob:; media-src 'self' data: blob:; font-src 'self'; connect-src ${connect} inkasset:; object-src 'none'; frame-src 'none'; base-uri 'none'`
    ]}});
  });
  const portraitMatting = createPortraitMattingRunner({
    appPath: app.getAppPath(),
    resourcesPath: process.resourcesPath,
    env: process.env,
    validateCutout: validPortraitCutout
  });
  registerIpcHandlers(ipcMain, portraitMatting);
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
