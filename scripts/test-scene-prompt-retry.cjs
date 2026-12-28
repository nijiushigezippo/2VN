const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const http = require('node:http');
const path = require('node:path');
const { _electron, expect } = require('@playwright/test');

async function main() {
  await fs.mkdir(path.resolve('.task'), { recursive: true });
  const work = await fs.mkdtemp(path.resolve('.task/scene-prompt-retry-'));
  const fixtureModule = path.join(work, 'fixture.cjs');
  require('esbuild').buildSync({
    stdin: { contents: [
      "export { approvedStyle, baseProject, PNG_C } from './tests/helpers/visual-fixture';",
      "export { bookSourceFingerprint, bookLimits, getReadingWindow } from './src/shared/reading-flow';",
      "export { buildEnvironmentPrompt } from './src/shared/scene-environment';",
      "export { SceneSchema } from './src/shared/schema';"
    ].join('\n'), resolveDir: process.cwd() },
    outfile: fixtureModule, platform: 'node', bundle: true
  });
  const { approvedStyle, baseProject, bookSourceFingerprint, SceneSchema } = require(fixtureModule);
  const project = approvedStyle(baseProject('旧宅的木门敞开。\n她拾起了钥匙。'));
  project.scenes = [
    SceneSchema.parse({ id: 'scene-1', summary: '旧宅', location: '旧宅', paragraphStartIdx: 0, paragraphEndIdx: 2,
      evidenceRefs: [{ paragraphId: 'p-0', quote: '旧宅的木门敞开。' }] }),
    SceneSchema.parse({ id: 'scene-2', type: 'illustration', summary: '钥匙特写', paragraphStartIdx: 1, paragraphEndIdx: 2 })
  ];
  project.readingPlan = { ...project.readingPlan, status: 'draft', startIdx: 0, endIdx: 2 };
  project.storyState = { facts: [], identities: [], windows: [], conflicts: [], bookPreparation: {
    totalWindows: 1, sourceFingerprint: bookSourceFingerprint(project), pending: [],
    sourceChecks: [{ start: 0, end: 2, facts: true, identity: true, coverage: true }]
  } };
  const projectFile = path.join(work, 'retry.inkscene.json');
  await fs.writeFile(projectFile, JSON.stringify(project));
  const calls = [], images = [];
  let releaseFirst;
  const first = new Promise(resolve => { releaseFirst = resolve; });
  const server = http.createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    if (req.url==='/v1/images/generations') {
      images.push(JSON.parse(body).prompt);
      res.setHeader('Content-Type','application/json');
      res.end(JSON.stringify({data:[{b64_json:require(fixtureModule).PNG_C.split(',')[1]}]}));
      return;
    }
    const system = JSON.parse(body).messages[0].content;
    let payload;
    if (system.includes('背景环境整理助手')) {
      calls.push('background');
      if (calls.length === 1) {
        await first;
        payload = { environments: [] };
      } else {
        payload = { environments: [{ sceneId: 'scene-1', environment: { description: '旧宅内木门敞开，石墙纹理清晰',
          layout: '木门位于石墙正中，地面向内延伸', camera: '平视中景广角', ambient: '安静清幽', objects: ['木门'],
          timeOfDay: '不明', lighting: '柔和自然光', weather: '不明', materials: ['木材', '石材'] } }] };
      }
    } else if (system.includes('原文核对员')) {
      calls.push('review');
      const row=JSON.parse(JSON.parse(body).messages.at(-1).content).entries[0];
      payload = { reviews: [{ id: row.id, matchesSource: true }] };
    } else if (system.includes('剧情插画')) {
      calls.push('illustration');
      payload = { visualPrompt: '近景，她弯腰拾起一把钥匙。' };
    } else {
      res.writeHead(400).end();
      return;
    }
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(payload) } }] }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  let app;
  try {
    const profile = path.join(work, 'profile');
    await fs.mkdir(profile);
    await fs.writeFile(path.join(profile, 'settings.json'), JSON.stringify({ schemaVersion: 1, saveApiKeys: false, readingEngine: 'classic',
      imageProvider: {enabled:true,model:'fixture-image',baseUrl:'http://127.0.0.1:'+server.address().port+'/v1'},
      textProvider: { model: 'fixture', protocol: 'openai-chat', baseUrl: 'http://127.0.0.1:' + server.address().port + '/v1' } }));
    const env = { ...process.env, INKSCENE_TEST_USER_DATA: profile };
    delete env.ELECTRON_RUN_AS_NODE;
    app = await _electron.launch({ executablePath: path.resolve(process.argv[2] || 'release/win-unpacked/2VN.exe'), env });
    await app.evaluate(({ dialog }, file) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] }); }, projectFile);
    const page = await app.firstWindow();
    page.setDefaultTimeout(8000);
    await page.getByRole('button', { name: '打开项目', exact: true }).click();
    const open = async pattern => {
      await page.locator('.editor-tabs').getByRole('button',{name:pattern}).click();
      await page.locator('.asset-gallery .art-preview').first().click();
    };
    const close = () => page.getByRole('button',{name:'关闭',exact:true}).click();
    const cg = page.locator('.reading-scene-card').filter({ hasText: '钥匙特写' });
    await expect(page.getByTestId('reading-deferred')).toContainText('1 张画面暂未通过');
    await page.getByRole('button', { name: '开始阅读并自动修复' }).click();
    await expect(page.locator('.reader-page')).toContainText('旧宅的木门敞开');
    await expect.poll(()=>calls).toEqual(['background']);
    releaseFirst();
    await expect.poll(()=>images.length).toBe(1);
    await page.locator('nav').getByRole('button',{name:'作品编辑', exact:true}).click();
    await expect(page.getByLabel('已有图片')).toHaveAttribute('value','1');
    await expect(page.getByTestId('reading-deferred')).toHaveCount(0);
    await open(/^重点特写/);
    await expect(cg).not.toContainText('环境数据尚未完整');
    await cg.getByRole('button', { name: '生成此插画提示词' }).click();
    await expect(cg.getByRole('status')).toContainText('已写入');
    await expect(cg).toContainText('近景，她弯腰拾起一把钥匙。');
    assert.deepEqual(calls, ['background', 'background', 'review', 'illustration']);
    await close();
    await page.getByRole('button', { name: '保存', exact: true }).click();
    await expect.poll(async () => JSON.parse(await fs.readFile(projectFile, 'utf8')).scenes[1].prompt).toContain('钥匙');
    const saved = JSON.parse(await fs.readFile(projectFile, 'utf8'));
    assert.equal(saved.readingPlan.deferredSceneIds, undefined);
    assert.equal(saved.scenes[0].image.meta.approvalMode,'reading-plan');
    assert.equal(saved.scenes[1].image,null);
    assert.equal(saved.readingPlan.sceneVersions['scene-1'], saved.scenes[0].promptVersion);
    assert.ok(saved.storyState.bookPreparation.visualReviews['scene-1']);
    assert.deepEqual(saved.storyState.bookPreparation.pending, []);
    // 旧版误拦截时并没有留下视觉审核指纹。模拟有空行的长篇，只跳过该图，无需整窗重跑。
    const { bookLimits, getReadingWindow, buildEnvironmentPrompt } = require(fixtureModule);
    const source = Array.from({ length: 1182 }, (_, i) =>
      i === 0 ? '清晨，长沙镖子岭。' : i < 83 && i % 2 ? '　' : '山路绕过竹林，雨后的树叶还挂着水珠。'.repeat(3)).join('\n');
    const legacy = approvedStyle(baseProject(source));
    legacy.version = '0.3.3';
    const windows = [];
    for (let start = 0; start < legacy.novel.paragraphs.length;) {
      const { endIdx: end } = getReadingWindow(legacy, start, bookLimits(start, 'large'));
      windows.push({ start, end });
      start = end;
    }
    assert.equal(windows[0].end, 93);
    const environment = { ...saved.scenes[0].environment, description: '远处山脊隐在薄雾中，不见建筑与人影。' };
    legacy.scenes = [{ ...saved.scenes[0], image:null, summary: '长沙镖子岭', location: '长沙镖子岭', environment,
      prompt: buildEnvironmentPrompt(environment), promptStatus: 'unreviewed',
      evidenceRefs: [{ paragraphId: 'p-0', quote: '长沙镖子岭' }] }];
    legacy.readingPlan = { ...legacy.readingPlan, status: 'draft', startIdx: 0, endIdx: 93, autoContinue: false };
    legacy.storyState = { ...project.storyState, bookPreparation: {
      totalWindows: windows.length, pace: 'large', skipWhitespace: true, sourceFingerprint: bookSourceFingerprint(legacy),
      pending: windows.map(row => ({ ...row, reason: row.start ? '尚未核对' : '背景正向提示词包含人物元素「人影」' })),
      sourceChecks: [{ ...windows[0], facts: true, identity: true, coverage: true, closeups: true }]
    } };
    const oldFile = path.join(work, 'legacy.inkscene.json');
    await fs.writeFile(oldFile, JSON.stringify(legacy));
    await app.evaluate(({ dialog }, file) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] }); }, oldFile);
    await page.getByRole('button', { name: '打开', exact: true }).click();
    await expect(page.getByTestId('reading-deferred')).toContainText('1 张画面暂未通过');
    await expect(page.locator('.editor-header h1')).toHaveText(legacy.name);
    await open(/^场景背景/);
    await expect(page.locator('.reading-scene-card')).toContainText('尚未通过原文核对');
    await expect(page.locator('.reading-scene-card')).not.toContainText('包含人物元素');
    await close();
    await page.getByRole('button', { name: '开始阅读并自动修复' }).click();
    await expect(page.locator('.reader-page')).toContainText('清晨，长沙镖子岭。');
    await expect.poll(()=>images.length).toBe(2);
    await expect.poll(async()=>{await page.getByRole('button', { name: '保存', exact: true }).click();
      return JSON.parse(await fs.readFile(oldFile,'utf8')).scenes[0].image?.meta?.status;
    }).toBe('approved');
    await page.getByRole('button', { name: '保存', exact: true }).click();
    await expect.poll(async () => JSON.parse(await fs.readFile(oldFile, 'utf8')).readingPlan.status).toBe('approved');
    const migrated = JSON.parse(await fs.readFile(oldFile, 'utf8'));
    assert.equal(migrated.novel.fullText, source);
    assert.equal(migrated.readingPlan.deferredSceneIds, undefined);
    assert.equal(migrated.storyState.bookPreparation.pending[0].start, 93);
    assert.deepEqual(calls.splice(0), ['background','background','review','illustration','background','review']);
    console.log('Passed 1182-paragraph legacy project, one deferred slot repaired without rerunning analysis.');
    // 新导入时，完整的风格仍是草稿。三张自动特写与风格应同时通过确认。
    const fresh = approvedStyle(baseProject('木桌上的铜钥匙。\n窗边的旧信封。\n远处的钟楼。'));
    fresh.visualStyle.status = 'unreviewed';
    fresh.readingPlan = { ...fresh.readingPlan, status: 'draft', startIdx: 0, endIdx: 3, autoContinue: false };
    fresh.scenes = fresh.novel.paragraphs.map(({ id, text }, index) => SceneSchema.parse({
      id: 'scene-' + index, type: 'illustration', closeup: true, summary: '重点特写',
      paragraphStartIdx: index, paragraphEndIdx: index + 1, prompt: text + '清晨逆光，细节特写。',
      evidenceRefs: [{ paragraphId: id, quote: text }], promptStatus: 'unreviewed', promptVersion: 1
    }));
    const cgFile = path.join(work, 'closeups.inkscene.json');
    await fs.writeFile(cgFile, JSON.stringify(fresh));
    await page.waitForFunction(() => !document.querySelector('.dirty-dot'));
    await app.evaluate(({ dialog }, file) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] }); }, cgFile);
    await page.getByRole('button', { name: '打开', exact: true }).click();
    await expect(page.locator('.editor-tabs')).toContainText('重点特写与插画 · 3');
    await page.locator('.editor-tabs').getByRole('button',{name:/^重点特写/}).click();
    await expect(page.locator('.asset-gallery article').filter({ hasText: '待确认' })).toHaveCount(3).catch(async error => {
      console.error((await page.locator('body').innerText()).slice(-900));
      throw error;
    });
    await expect(page.getByTestId('reading-deferred')).toHaveCount(0);
    await page.getByRole('button', { name: '确认并开始阅读', exact: true }).click();
    await expect(page.locator('.reader-page')).toContainText('木桌上的铜钥匙');
    await expect.poll(()=>images.length).toBe(5);
    await page.getByRole('button', { name: '保存', exact: true }).click();
    await expect.poll(async () => JSON.parse(await fs.readFile(cgFile, 'utf8')).readingPlan.closeupVersions)
      .toEqual({ 'scene-0': 1, 'scene-1': 1, 'scene-2': 1 });
    assert.deepEqual(calls, []);
    console.log('Passed joint approval of draft style and three automatic closeups.');
    const skipped = JSON.parse(await fs.readFile(cgFile, 'utf8'));
    skipped.version = '0.3.5';
    skipped.readingPlan.deferredSceneIds = Object.keys(skipped.readingPlan.closeupVersions);
    delete skipped.readingPlan.closeupVersions;
    skipped.scenes.forEach((scene,i) => { scene.promptStatus = 'unreviewed'; scene.image=null;
      scene.prompt=i===0?'界面包含对话框和选项按钮':'';
      scene.cgPresentation=['closeup','overlay','full'][i]; });
    const skippedFile = path.join(work, 'skipped.inkscene.json');
    await fs.writeFile(skippedFile, JSON.stringify(skipped));
    await page.waitForFunction(() => !document.querySelector('.dirty-dot'));
    await app.evaluate(({ dialog }, file) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] }); }, skippedFile);
    await page.getByRole('button', { name: '打开', exact: true }).click();
    await expect.poll(()=>images.length,{timeout:16000}).toBe(8);
    await expect.poll(async()=>{await page.getByRole('button',{name:'保存',exact:true}).click();
      return JSON.parse(await fs.readFile(skippedFile,'utf8')).scenes.filter(s=>s.image?.meta?.approvalMode==='reading-plan').length;
    }).toBe(3);
    const completed=JSON.parse(await fs.readFile(skippedFile,'utf8'));
    assert.equal(completed.readingPlan.deferredSceneIds,undefined);
    assert.deepEqual(completed.readingPlan.closeupVersions,{'scene-0':2,'scene-1':2,'scene-2':2});
    assert.deepEqual(calls,['illustration','review','illustration','review','illustration','review']);
    assert.doesNotMatch(images.join(), /选项按钮/);
    console.log('Passed automatic repair and generation of closeup, overlay and full illustration.');
    await page.locator('nav').getByRole('button',{name:'作品编辑', exact:true}).click();
    await page.locator('.editor-tabs').getByRole('button',{name:/^重点特写/}).click();
    await page.getByRole('button',{name:'在经典阅读器查看第 2 段'}).click();
    await expect(page.locator('.reader-page')).toContainText('窗边的旧信封');
    await page.getByRole('button', { name: '保存', exact: true }).click();
    await expect.poll(async () => JSON.parse(await fs.readFile(skippedFile, 'utf8')).readingProgress.paragraphIdx).toBe(1);
    assert.equal(calls.length,6);
    console.log('Passed closeup jump and saved reader position.');
    console.log('Passed packaged scene card retries, failure feedback, source review, and saved prompts.');
  } finally {
    releaseFirst();
    await app?.close();
    server.close();
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
