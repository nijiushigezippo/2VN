const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const path = require('node:path');
const { crc32, deflateSync } = require('node:zlib');
const { _electron } = require('@playwright/test');
const esbuild = require('esbuild');

const root = path.resolve(__dirname, '..');
const runFile = promisify(execFile);
const sleep = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));

async function until(description, callback, limit = 90000) {
  const waitUntil = Date.now() + limit;
  while (Date.now() < waitUntil) {
    const result = await callback();
    if (result) return result;
    await sleep(200);
  }
  throw new Error(`等待超时：${description}`);
}

async function readJson(filename) {
  return fs.readFile(filename, 'utf8').then(JSON.parse).catch(() => null);
}

function png(color) {
  const chunk = (name, payload) => {
    const type = Buffer.from(name);
    const length = Buffer.alloc(4);
    length.writeUInt32BE(payload.length);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(Buffer.concat([type, payload])));
    return Buffer.concat([length, type, payload, crc]);
  };
  const channels = Buffer.from([0, ...color, 255]);
  return 'data:image/png;base64,' + Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    chunk('IHDR', Buffer.from('00000001000000010806000000', 'hex')),
    chunk('IDAT', deflateSync(channels)),
    chunk('IEND', Buffer.alloc(0))
  ]).toString('base64');
}

async function nativeAdvance(pid, projectDirectory, clicks = 1) {
  const projectLiteral = projectDirectory.replaceAll("'", "''");
  await runFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', [
    `$fixture = Get-CimInstance Win32_Process -Filter "ProcessId=${pid}"`,
    `if (!$fixture.CommandLine -or !$fixture.CommandLine.Contains('${projectLiteral}')) { throw 'Unexpected window owner' }`,
    `Add-Type 'using System; using System.Runtime.InteropServices; public class InkSceneInput {
      [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr window, uint message, IntPtr w, IntPtr l);
      [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr window, IntPtr insertAfter, int x, int y, int width, int height, uint flags);
    }'`,
    `$game = Get-Process -Id ${pid}`,
    '$shell = New-Object -ComObject WScript.Shell',
    `if ($game.MainWindowHandle -eq [IntPtr]::Zero) { throw 'Missing fixture window' }`,
    '[void] [InkSceneInput]::SetWindowPos($game.MainWindowHandle, [IntPtr] (-1), 0, 0, 0, 0, 0x0013)',
    `[void] $shell.AppActivate(${pid})`,
    'Start-Sleep -Milliseconds 200',
    `for ($i = 0; $i -lt ${clicks}; $i++) {`,
    '  $point = [IntPtr] (400 + 200 * 65536)',
    '  [void] [InkSceneInput]::PostMessage($game.MainWindowHandle, 0x0201, [IntPtr] 1, $point)',
    '  [void] [InkSceneInput]::PostMessage($game.MainWindowHandle, 0x0202, [IntPtr] 0, $point)',
    '}'
  ].join('; ')], { windowsHide: true, timeout: 10000 });
}

async function screenshotPixel(pid, projectDirectory, x, y, capturePath) {
  const projectLiteral = projectDirectory.replaceAll("'", "''");
  const result = await runFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', [
    `$fixture = Get-CimInstance Win32_Process -Filter "ProcessId=${pid}"`,
    `if (!$fixture.CommandLine -or !$fixture.CommandLine.Contains('${projectLiteral}')) { throw 'Unexpected window owner' }`,
    "Add-Type -AssemblyName System.Drawing",
    `Add-Type 'using System; using System.Runtime.InteropServices; public class InkScenePixels {
      [StructLayout(LayoutKind.Sequential)] public struct Rect { public int Left, Top, Right, Bottom; }
      [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr window, out Rect rect);
    }'`,
    `$game = Get-Process -Id ${pid}`,
    '$rect = New-Object InkScenePixels+Rect',
    'if (![InkScenePixels]::GetWindowRect($game.MainWindowHandle, [ref]$rect)) { throw "Window missing" }',
    capturePath ? '$bmp = New-Object System.Drawing.Bitmap ($rect.Right-$rect.Left),($rect.Bottom-$rect.Top)' : '$bmp = New-Object System.Drawing.Bitmap 1,1',
    '$graphics = [System.Drawing.Graphics]::FromImage($bmp)',
    capturePath ? '$graphics.CopyFromScreen($rect.Left, $rect.Top, 0, 0, $bmp.Size)' : `$graphics.CopyFromScreen(($rect.Left+${x}), ($rect.Top+${y}), 0, 0, $bmp.Size)`,
    capturePath ? `$bmp.Save('${capturePath.replaceAll("'", "''")}', [System.Drawing.Imaging.ImageFormat]::Png)` : '$p = $bmp.GetPixel(0,0)',
    capturePath ? `$p = $bmp.GetPixel(${x},${y})` : '$p = $bmp.GetPixel(0,0)',
    'Write-Output "$($p.R),$($p.G),$($p.B)"',
    '$graphics.Dispose()',
    '$bmp.Dispose()'
  ].join('; ')], { windowsHide: true, timeout: 10000 });
  return result.stdout.trim();
}

async function main() {
  const evidenceDirectory = path.join(root, '.task', 'renpy-live');
  await fs.mkdir(evidenceDirectory, { recursive: true });
  const workspace = await fs.mkdtemp(path.join(evidenceDirectory, '端到端-'));
  const profile = path.join(workspace, 'profile');
  const appData = path.join(workspace, 'appdata');
  await fs.mkdir(appData, { recursive: true });
  const testMoves = ['她走进车站', '她来到钟楼', '她回到书房'];
  const source = Array.from({ length: 3 }, (_, chapter) => [
    `第${chapter + 1}章 雨后的档案`,
    ...Array.from({ length: 35 }, (_, paragraph) =>
      chapter === 0 && paragraph === 8
        ? '一位女生反映：她听见隔壁宿舍的门外有人轻轻敲门，后来她梦到自己站在又长又窄的走廊尽头，窗外透进一束微光。' :
      `${paragraph + 1} ${chapter === 0 && testMoves[paragraph - 5] ? `${testMoves[paragraph - 5]}。` : ''}${paragraph < 3 ? '林乔' : ['林乔', '方屿', '顾阅'][paragraph % 3]}说：“[灯] {微光} 50% C:\\档案。”` +
      ('她把蓝色的书放回靠窗的架子，雨水顺着玻璃流下。'.repeat(13)))
  ].join('\r\n\r\n')).join('\r\n\r\n');
  const executablePath = process.argv[2] ? path.resolve(root, process.argv[2]) : require('electron');
  const settings = { schemaVersion: 1, separateReader:true }; // explicit independent-window survival test
  await fs.mkdir(profile, { recursive: true });
  await fs.writeFile(path.join(profile, 'settings.json'), JSON.stringify(settings));
  const env = { ...process.env, INKSCENE_TEST_USER_DATA: profile, APPDATA: appData, LOCALAPPDATA: appData };
  const args = process.argv[2] ? [] : [root];
  const launch = () => _electron.launch({ executablePath, env, args, cwd: root, timeout: 30000 });
  let app = await launch();
  let nativePid;
  let nativeProject;
  try {
    const page = await app.firstWindow();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const importFromShelf = page.locator('.bookshelf-page').getByRole('button', { name: '导入小说' });
    await page.waitForFunction(() => document.querySelector('.bookshelf-page, textarea'));
    if (await importFromShelf.count()) await importFromShelf.click();
    await page.locator('textarea').first().fill(source);
    await page.getByRole('button', { name: /下一步 · 选择模式/ }).click();
    await page.getByRole('button', { name: /仅导入原文/ }).click();
    await page.getByTestId('reading-open-engine').click();

    const cacheRoot = path.join(profile, 'runtime-reader');
    nativeProject = await until('生成原文剧本', async () => {
      const recent = await readJson(path.join(cacheRoot, 'last-reader.json'));
      return recent && path.join(cacheRoot, recent.projectKey, `${recent.scriptVersion ?? 'live-v1'}-${recent.source}`);
    });
    const heartbeat = path.join(nativeProject, 'inkscene-reader-heartbeat.json');
    const configPath = path.join(nativeProject, 'inkscene-live-session.json');
    const manifest = await readJson(path.join(nativeProject, 'source_manifest.json'));
    assert.equal(manifest.chapters.length, 3);
    assert.ok(manifest.paragraphs.length > 100);
    assert.ok(source.length > 24000);
    assert.equal((await fs.readFile(path.join(nativeProject, 'source.txt'), 'utf8')).replace(/\r\n/g, '\n'),
      source.replace(/\r\n/g, '\n'));
    const config = await readJson(configPath);
    const first = await until('原生阅读器进入原文', async () => {
      const value = await readJson(heartbeat);
      return value?.pid && value.ordinal === 0 && value.sessionId === config.sessionId ? value : null;
    });
    nativePid = first.pid;
    assert.ok(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isMinimized()));
    console.log(JSON.stringify({ step: 'original-only game, native position and minimized manager', workspace, nativePid }));

    const current = async endpoint => {
      const session = await readJson(configPath);
      const response = await fetch(session.origin + '/v1/' + endpoint, { headers: {
        Authorization: `Bearer ${session.token}`,
        'X-InkScene-Session': session.sessionId,
        'X-InkScene-Project': Buffer.from(session.projectId).toString('base64url'),
        'X-InkScene-Source': session.sourceFingerprint
      } });
      assert.equal(response.status, 200);
      return response.json();
    };
    const step = async () => {
      const previous = (await readJson(heartbeat)).ordinal;
      for (let attempt = 0; attempt < 3; attempt++) {
        await nativeAdvance(nativePid, nativeProject);
        const advanced = await until('原生界面推进一个片段', async () => {
          const value = await readJson(heartbeat);
          return value?.ordinal > previous && value;
        }, 1600).catch(() => null);
        if (advanced) return advanced;
      }
      const capture = path.join(workspace, 'input-failure.png');
      await screenshotPixel(nativePid, nativeProject, 240, 44, capture).catch(() => {});
      throw new Error(`原生界面停在片段 ${previous}。${capture}`);
    };
    assert.equal((await current('status')).plan, 'empty');
    const recovered = await page.evaluate(() => window.inkscene.liveReaderRecovery());
    assert.equal(recovered.ok, true, recovered.error);
    assert.equal(recovered.data.id, config.projectId);
    const project = recovered.data;
    const ipcSession = await page.evaluate(snapshot => window.inkscene.liveReaderStart(snapshot), project);
    assert.equal(ipcSession.ok, true, ipcSession.error);
    const meta = { kind: 'base', baseId: null, referenceId: null, status: 'approved',
      styleVersion: 0, designVersion: 0, promptVersion: 0, approvalMode: 'manual' };
    const asset = (id, rgb, options = {}) => ({ dataUrl: png(rgb), meta: { ...meta, id, ...options } });
    const charcoal = '26,80,92';
    const teal = '28,134,90';
    const orange = '220,100,56';
    const pink = '180,66,112';
    // Probe the upper edge of the portrait inside the new gradient.
    const matches = (pixel, expected) => pixel.split(',').every((channel, i) =>
      Math.abs(Number(channel) - Number(expected.split(',')[i])) <= 4);
    project.visualStyle.status = 'approved';
    project.scenes = [{ id: 'scene-0', location: '书房', paragraphStartIdx: 0, paragraphEndIdx: 4,
      promptStatus: 'approved', evidenceRefs: [{ paragraphId: 'p-0', quote: '雨后的档案' }],
      image: asset('background-v1', charcoal.split(',').map(Number)) },
    { id: 'scene-1', type: 'illustration', cgPresentation: 'full', paragraphStartIdx: 4, paragraphEndIdx: 5,
      promptStatus: 'approved', evidenceRefs: [{ paragraphId: 'p-4', quote: '说：' }],
      image: asset('full-cg', [142, 68, 220]) },
    { id: 'scene-2', type: 'illustration', closeup: true, cgPresentation: 'closeup', paragraphStartIdx: 5, paragraphEndIdx: 6,
      promptStatus: 'approved', evidenceRefs: [{ paragraphId: 'p-5', quote: '说：' }],
      image: null },
    { id: 'scene-3', location: '车站', paragraphStartIdx: 6, paragraphEndIdx: 7,
      promptStatus: 'approved', evidenceRefs: [{ paragraphId: 'p-6', quote: testMoves[0] }],
      transitionEvidence: { paragraphId: 'p-6', quote: testMoves[0] } },
    { id: 'scene-4', location: '钟楼', paragraphStartIdx: 7, paragraphEndIdx: 8,
      promptStatus: 'approved', evidenceRefs: [{ paragraphId: 'p-7', quote: testMoves[1] }],
      transitionEvidence: { paragraphId: 'p-7', quote: testMoves[1] },
      image: { ...asset('bad-image', [214, 128, 32]), dataUrl: 'data:image/png;base64,iVBORw0KGgo=' } },
    { id: 'scene-5', location: '书房', paragraphStartIdx: 8, paragraphEndIdx: project.novel.paragraphs.length,
      promptStatus: 'approved', evidenceRefs: [{ paragraphId: 'p-8', quote: testMoves[2] }],
      transitionEvidence: { paragraphId: 'p-8', quote: testMoves[2] },
      image: asset('background-return', teal.split(',').map(Number)) }];
    project.characters = ['林乔', '方屿', '顾阅'].map((name, index) => ({
      id: ['char-lin', 'char-fang', 'char-gu'][index], name, visualDesign: { status: 'approved' },
      basePortrait: asset(`portrait-${index + 1}`, orange.split(',').map(Number))
    }));
    project.dialogueLines = project.novel.paragraphs.slice(1, 4).map(paragraph => ({
      paragraphId: paragraph.id, speakerId: 'char-lin', speakerName: '林乔', emotion: 'happy'
    }));
    const update = async snapshot => {
      const answer = await page.evaluate(({ id, snapshot }) => window.inkscene.liveReaderUpdate(id, snapshot, {
        plan: 'empty', task: '', succeeded: 0, failed: 0, textAvailable: false, imagesAvailable: false
      }), { id: ipcSession.data.sessionId, snapshot });
      assert.equal(answer.ok, true, answer.error);
    };
    const latePortrait = project.characters[0].basePortrait;
    project.characters[0].basePortrait = null;
    await update(project);
    const openingNarration = await step();
    assert.equal(openingNarration.ordinal, 1);
    const published = await until('第一版背景原子发布', async () => {
      const value = await current('assets');
      return value.background?.id === 'background-v1' && value;
    });
    await until('原位显示第一版背景', async () => (await screenshotPixel(nativePid, nativeProject, 240, 44)) === charcoal);
    assert.equal((await readJson(heartbeat)).ordinal, openingNarration.ordinal);
    const waitingSpeaker = await step();
    await until('当前发言人尚未获得立绘', async () => {
      const state = await current('assets');
      return state.unit === waitingSpeaker.ordinal && state.speaker === '林乔' && !state.portrait;
    });
    project.characters[0].basePortrait = latePortrait;
    await update(project);
    await until('在对白片段显示人物', async () => {
      const value = await current('assets');
      return value.speaker === '林乔' && value.segmentKind === 'dialogue' &&
        matches(await screenshotPixel(nativePid, nativeProject, 340, 320), orange);
    });
    assert.equal((await readJson(heartbeat)).ordinal, waitingSpeaker.ordinal);
    project.scenes[0].image = asset('background-v2', teal.split(',').map(Number));
    project.characters[0].expressionPortraits = {
      happy: asset('expression-v2', pink.split(',').map(Number), {
        kind: 'expression', baseId: 'portrait-1', referenceId: 'portrait-1'
      })
    };
    const beforeImageUpdate = (await readJson(heartbeat)).ordinal;
    await update(project);
    await until('第二版素材发布', async () => (await current('assets')).background?.id === 'background-v2');
    await until('原位替换背景', async () => (await screenshotPixel(nativePid, nativeProject, 240, 44)) === teal);
    assert.equal((await readJson(heartbeat)).ordinal, beforeImageUpdate);
    await until('原位替换当前说话人的表情', async () =>
      matches(await screenshotPixel(nativePid, nativeProject, 340, 320), pink), 15000);
    await screenshotPixel(nativePid, nativeProject, 240, 44, path.join(workspace, 'dialogue.png'));
    const afterSpeech = await step();
    await until('同场景旁白隐藏上一句立绘', async () => {
      const assets = await current('assets');
      return assets.unit === afterSpeech.ordinal && assets.segmentKind === 'narration' &&
        assets.portrait === null && !assets.cast?.length &&
        (await screenshotPixel(nativePid, nativeProject, 340, 320)) === (await screenshotPixel(nativePid, nativeProject, 120, 340));
    }, 15000);
    console.log(JSON.stringify({ step: 'same-scene narration cleared the speaker portrait', ordinal: afterSpeech.ordinal }));
    if (process.env.INKSCENE_RENPY_PORTRAIT_ONLY === '1') {
      const stopped = await page.evaluate(id => window.inkscene.liveReaderStop(id), ipcSession.data.sessionId);
      assert.equal(stopped.ok, true, stopped.error);
      await until('受控退出立绘测试窗口', async () => {
        try { process.kill(nativePid, 0); return false; } catch { return true; }
      }, 15000);
      nativePid = null;
      assert.deepEqual(errors, []);
      console.log(JSON.stringify({ passed: true, workspace }));
      return;
    }
    await fs.access(path.join(nativeProject, 'game', published.background.file));
    console.log(JSON.stringify({ step: 'same native window displayed two background versions, portrait and expression', nativePid }));
    const beforeBurst = await readJson(heartbeat);
    await nativeAdvance(nativePid, nativeProject, 12);
    const afterBurst = await until('连续推进同一场景', async () => {
      const value = await readJson(heartbeat);
      return value?.ordinal > beforeBurst.ordinal + 2 && value;
    }, 15000);
    assert.equal(await screenshotPixel(nativePid, nativeProject, 240, 44), teal);
    console.log(JSON.stringify({ step: 'rapid advance preserved background', from: beforeBurst.ordinal, to: afterBurst.ordinal, pixel: teal }));
    const advanceTo = async paragraphIndex => {
      const target = manifest.units.find(unit => unit.paragraphIndex === paragraphIndex && unit.segmentIndex === 1).ordinal;
      let value = await readJson(heartbeat);
      while (value.ordinal < target) {
        const difference = target - value.ordinal;
        await nativeAdvance(nativePid, nativeProject, difference > 4 ? difference - 2 : 1);
        const previous = value.ordinal;
        value = await until('原生段落推进', async () => {
          const item = await readJson(heartbeat);
          return item?.ordinal > previous && item;
        }, 1600).catch(() => step());
      }
      assert.equal(manifest.units[value.ordinal].paragraphIndex, paragraphIndex);
      await sleep(700);
    };
    await advanceTo(4);
    assert.equal(await screenshotPixel(nativePid, nativeProject, 240, 44, path.join(workspace, 'cg.png')), '142,68,220');
    assert.equal((await current('assets')).speaker, '林乔');
    await advanceTo(5);
    const waitingCloseup = (await readJson(heartbeat)).ordinal;
    assert.equal((await current('assets')).cg, null);
    project.scenes[2].image = asset('closeup', [214, 128, 32]);
    await update(project);
    await until('原位接收后台完成的自动特写', async () =>
      (await screenshotPixel(nativePid, nativeProject, 625, 250)) === '214,128,32');
    assert.equal((await readJson(heartbeat)).ordinal, waitingCloseup);
    console.log(JSON.stringify({ step: 'late portrait and closeup displayed without changing reading position' }));
    assert.equal(await screenshotPixel(nativePid, nativeProject, 240, 44, path.join(workspace, 'closeup.png')), teal);
    assert.equal(await screenshotPixel(nativePid, nativeProject, 625, 250), '214,128,32');
    assert.equal((await current('assets')).speaker, '方屿');
    await advanceTo(6);
    assert.notEqual(await screenshotPixel(nativePid, nativeProject, 240, 44, path.join(workspace, 'pending.png')), teal);
    assert.equal((await current('assets')).speaker, '顾阅');
    assert.equal((await current('assets')).background, null);
    await advanceTo(7);
    assert.notEqual(await screenshotPixel(nativePid, nativeProject, 240, 44), teal);
    assert.equal((await current('assets')).background, null);
    await advanceTo(8);
    assert.equal(await screenshotPixel(nativePid, nativeProject, 240, 44, path.join(workspace, 'return.png')), teal);
    console.log(JSON.stringify({ step: 'full CG, close-up, pending and corrupt locations, return to reused background', workspace }));
    const qualityModule = path.join(workspace, 'quality-fixture.cjs');
    esbuild.buildSync({ stdin: { contents: "export { reportSceneAssetIssue } from './src/shared/scene-asset-quality';", resolveDir: root },
      bundle: true, platform: 'node', format: 'cjs', outfile: qualityModule, logLevel: 'silent' });
    const { reportSceneAssetIssue } = require(qualityModule);
    const priorQuarantine = await readJson(heartbeat);
    const quarantined = reportSceneAssetIssue({ ...project, scenes: project.scenes.map(scene => ({ ...scene,
      imageArchive: scene.imageArchive ?? [] })) }, 'scene-5', 'ui_contamination');
    assert.equal(quarantined.scenes[0].image, null);
    assert.equal(quarantined.scenes[5].image, null);
    await update(quarantined);
    await until('桥接撤回原背景资产', async () => {
      const state = await current('assets');
      return state.sceneAssetReviewRequired && state.background === null && state.backgroundScope?.retainOnFailure === false;
    }, 5000);
    await until('原生窗口撤下已标记背景', async () =>
      (await screenshotPixel(nativePid, nativeProject, 240, 44)) !== teal, 15000).catch(async error => {
      const pixel = await screenshotPixel(nativePid, nativeProject, 240, 44, path.join(workspace, 'withdrawal-failure.png'));
      throw new Error(`${error.message}（当前像素 ${pixel}）`);
    });
    assert.equal((await readJson(heartbeat)).ordinal, priorQuarantine.ordinal);
    console.log(JSON.stringify({ step: 'shared contaminated image withdrawn in place', nativePid,
      ordinal: priorQuarantine.ordinal }));
    const insert = (id, location, narrativeFrame, quote) => ({
      id, location, narrativeFrame, paragraphStartIdx: 9, paragraphEndIdx: 10,
      promptStatus: 'approved', evidenceRefs: [{ paragraphId: 'p-9', quote }]
    });
    const room = insert('scene-6', '隔壁宿舍', 'reported', '她听见隔壁宿舍的门外有人轻轻敲门');
    const hall = insert('scene-7', '走廊', 'dream', '自己站在又长又窄的走廊尽头');
    quarantined.scenes.push(room, hall);
    await update(quarantined);
    await advanceTo(9);
    const roomUnit = (await readJson(heartbeat)).ordinal;
    assert.equal((await current('assets')).shotFrame, 'reported');
    assert.equal((await current('assets')).background, null);
    room.image = asset('room', [54, 86, 122]);
    hall.image = asset('hall', [88, 112, 156]);
    await update(quarantined);
    await until('证词背景在原位加载', async () => (await screenshotPixel(nativePid, nativeProject, 240, 44)) === '54,86,122');
    assert.equal((await readJson(heartbeat)).ordinal, roomUnit);
    const hallUnit = await step();
    assert.equal(manifest.units[hallUnit.ordinal].paragraphIndex, 9);
    await until('同段切换到梦境背景', async () => {
      const snapshot = await current('assets');
      if (snapshot.unit !== hallUnit.ordinal || snapshot.background?.id !== 'hall') return false;
      return matches(await screenshotPixel(nativePid, nativeProject, 240, 44), '88,112,156');
    }, 12000).catch(async error => {
      const snapshot = await current('assets');
      const pixel = await screenshotPixel(nativePid, nativeProject, 240, 44, path.join(workspace, 'hall.png'));
      throw new Error(error.message + ' unit=' + snapshot.unit + ' frame=' + snapshot.shotFrame + ' id=' + snapshot.background?.id + ' rgb=' + pixel);
    });
    assert.equal((await current('assets')).shotFrame, 'dream');
    console.log(JSON.stringify({ step: 'late reported background and subsequent dream shown in one paragraph' }));
    const beforeDisconnect = await readJson(heartbeat);
    const electronProcess = app.process();
    await app.evaluate(({ app }) => { setTimeout(() => app.quit(), 50); });
    await until('2VN 已关闭', () => electronProcess.exitCode !== null || electronProcess.signalCode !== null, 15000);
    app = null;
    await until('原生阅读器断线后保持运行', async () => {
      const value = await readJson(heartbeat);
      return value?.pid === nativePid && value.timestamp > beforeDisconnect.timestamp;
    });
    app = await launch();
    const reopened = await app.firstWindow();
    const reattach = await reopened.evaluate(async project => window.inkscene.liveReaderStart(project), recovered.data);
    assert.equal(reattach.ok, true, reattach.error);
    const renewed = await until('重新连接同一个原生窗口', async () => {
      const value = await readJson(heartbeat);
      return value?.pid === nativePid && value.sessionId && value.sessionId !== config.sessionId && value;
    });
    assert.equal((await current('session')).sessionId, renewed.sessionId);
    const stopped = await reopened.evaluate(id => window.inkscene.liveReaderStop(id), reattach.data.sessionId);
    assert.equal(stopped.ok, true, stopped.error);
    await until('受控退出阅读器', async () => {
      try { process.kill(nativePid, 0); return false; } catch { return true; }
    }, 15000);
    nativePid = null;
    assert.deepEqual(errors, []);
    console.log(JSON.stringify({ passed: true, workspace, steps: ['offline continuation', 'same-process reattach', 'controlled exit'] }));
  } catch (error) {
    console.error(error);
    throw error;
  } finally {
    if (nativePid && nativeProject && process.platform === 'win32') {
      // Clean up only the isolated native fixture if the test aborted.
      await runFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', [
        `$fixture = Get-CimInstance Win32_Process -Filter "ProcessId=${nativePid}"`,
        `if ($fixture.CommandLine -and $fixture.CommandLine.Contains('${nativeProject.replaceAll("'", "''")}')) { Stop-Process -Id ${nativePid} }`
      ].join('; ')], { windowsHide: true }).catch(() => {});
    }
    await app?.close().catch(() => {});
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
