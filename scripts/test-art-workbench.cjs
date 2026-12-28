const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const assert = require('node:assert/strict');
const { _electron, expect } = require('@playwright/test');
const { launchEnv } = require('./portrait-matting/qa-harness.cjs');

async function main() {
  const root = path.resolve(__dirname, '..');
  fs.mkdirSync(path.join(root, '.task'), { recursive: true });
  const work = fs.mkdtempSync(path.join(root, '.task/art-'));
  const fixture = path.join(work, 'fixture.cjs');
  require('esbuild').buildSync({ stdin: { contents:
    "export * from './src/shared/reading-flow';export * from './tests/helpers/visual-fixture';export * from './src/shared/visual-workflow';",
    resolveDir: root }, outfile: fixture, platform: 'node', bundle: true });
  const f = require(fixture);
  const book = f.approvedScene(f.approvedBaseProject('林溪推门。\n小溪回头。\n林姑娘问好。'));
  book.visualStyle.rendering = '写实数字绘画，雪景与走廊使用纵深构图';
  book.visualStyle.texture = '雪粒粗粝，细腻笔触';
  book.characters.push(...['小溪', '林姑娘'].map((name,i) => ({...book.characters[0], name, id: 'char-' + (i+1)})));
  book.scenes[0].image = f.createGeneratedAsset(book, {type:'scene',id:'scene-1'}, f.PNG_A, '旧图');
  book.scenes[0].image.meta.status = 'approved';
  book.readingProgress.paragraphIdx = 1;
  const file = path.join(work, 'book.inkscene.json');
  fs.writeFileSync(file, JSON.stringify(book));
  const requests = [];
  let releaseImage;
  const holdImage = new Promise(resolve => { releaseImage = resolve; });
  const server = http.createServer(async (req,res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    requests.push(JSON.parse(body));
    if (requests.length === 5) await holdImage;
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ data: [{ b64_json: f.PNG_C.split(',')[1] }] }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const exe = process.argv[2];
  let app, page;
  try {
    const env = launchEnv(root, work);
    delete env.ELECTRON_RUN_AS_NODE;
    app = await _electron.launch({ executablePath: exe ? path.resolve(exe) : require('electron'),
      args: exe ? [] : [root], cwd: root, env });
    page = await app.firstWindow();
    page.setDefaultTimeout(10000);
    page.on('dialog', d => d.accept().catch(()=>{}));
    page.on('pageerror', err => console.error(err.message));
    await app.evaluate(({dialog}, file) => { dialog.showOpenDialog = async () => ({ canceled:false, filePaths:[file] }); }, file);
    const settings = await page.evaluate(async baseUrl => {
      const value = (await window.inkscene.getSettings()).data.settings;
      return window.inkscene.saveSettings({ ...value, saveApiKeys:false, readingEngine:'classic',
        imageProvider:{...value.imageProvider, enabled:true, model:'fixture-image', baseUrl, timeoutMs:5000} }, { image:'fixture-only' });
    }, 'http://127.0.0.1:' + server.address().port + '/v1');
    assert.ok(settings.ok, settings.error);
    await page.reload();
    const click = (scope, name) => scope.getByRole('button', { name, exact:true }).click();
    await click(page,'打开项目');
    await page.locator('.asset-gallery article').first().waitFor();
    await click(page,'我的书架');
    await click(page,'编辑项目《视觉测试》');
    await page.reload();
    await click(page,'编辑项目《视觉测试》');
    const actor = page.locator('.art-row').first();
    const scene = page.locator('.art-stack').first();
    const gallery = page.locator('.asset-gallery');
    await expect(gallery.locator('article')).toHaveCount(3);
    await expect(page.locator('.style-review')).toHaveCount(0);
    await page.getByLabel('搜索素材').fill('林姑娘');
    await expect(gallery.locator('article')).toHaveCount(1);
    await page.getByLabel('搜索素材').clear();
    await page.getByLabel('筛选素材').selectOption('已生成');
    await expect(gallery.locator('article')).toHaveCount(3);
    await page.screenshot({path:path.join(work,'gallery.png')});
    await gallery.locator('.art-preview').first().click();
    await expect(actor.locator('.art-state')).toHaveText('已生成');
    await actor.scrollIntoViewIfNeeded();
    await page.screenshot({path:path.join(work,'actor.png')});
    await actor.locator('.art-preview').click();
    await expect(page.locator('dialog .art-full')).toBeVisible();
    await click(page.locator('dialog').last(),'关闭');
    assert.equal(requests.length,0);
    const prompt = '乌黑及肩直发，穿深蓝针织衫，神情平静。';
    const dialog = page.locator('dialog[open]').last();
    for (const [card,text] of [[actor,prompt],[scene,'雨后傍晚的小巷，石板与远处灯光倒映在河水中。']]) {
      if (card === scene) {
        await click(dialog,'关闭');
        await page.getByRole('button',{name:/^场景背景 ·/}).click();
        await gallery.locator('.art-preview').first().click();
        await expect(scene.locator('.art-state')).toHaveText('已生成');
      }
      await card.scrollIntoViewIfNeeded();
      await expect(card.locator('.art-media img')).toHaveAttribute('src', /^data:image/);
      const original = await card.locator('.art-media img').getAttribute('src');
      await card.locator('textarea').fill(text);
      if (card === actor) {
        await card.getByText('基准立绘提示词',{exact:true}).click();
        const outgoing = card.locator('details').filter({hasText:'下次生图的正向提示词'});
        await expect(outgoing).toContainText(prompt);
        await expect(outgoing).not.toContainText('雪');
      }
      await click(card,'保存修改');
      await expect(card.locator('.art-state')).toHaveText('已修改');
      await click(card,'重新生成图片');
      const slider = page.getByRole('slider', {name:'拖动对比原图与新图'});
      await expect(slider).toHaveAttribute('aria-valuenow','50');
      await slider.press('ArrowLeft');
      await expect(slider).toHaveAttribute('aria-valuenow','51');
      await click(dialog,'并排查看');
      await expect(page.locator('.art-compare img')).toHaveCount(2);
      await click(dialog,'滑动对比');
      await click(dialog,'保留原图');
      await card.locator('.art-media').scrollIntoViewIfNeeded();
      await expect(card.locator('.art-media img')).toHaveAttribute('src',original);
      await click(card,'重新生成图片');
      await click(dialog,'采用新图');
      await expect(card.locator('.art-state')).toHaveText('已生成');
      await click(card,'历史版本 · 1');
      await click(dialog,'恢复此版本');
      await card.locator('.art-media').scrollIntoViewIfNeeded();
      await expect(card.locator('.art-state')).toHaveText('已生成');
      await expect(card.locator('.art-media img')).toHaveAttribute('src',original);
    }
    assert.equal(requests.length,4);
    assert.ok(requests[0].prompt.includes(prompt));
    assert.ok(!requests[0].prompt.includes('雪'));
    assert.ok(requests[2].prompt.includes('雪景'));
    await click(dialog,'关闭');
    await page.getByRole('button',{name:/^角色立绘 ·/}).click();
    await click(page,'合并重复角色');
    for (const check of await dialog.getByRole('checkbox').all()) await check.check();
    await dialog.locator('select').selectOption('char-1');
    await dialog.getByRole('radio').last().check();
    await dialog.locator('textarea').fill(prompt);
    await click(dialog,'确认合并角色');
    await expect(gallery.locator('article')).toHaveCount(1);
    await click(page,'保存');
    await expect(page.locator('.dirty-dot')).toHaveCount(0);
    await expect.poll(() => JSON.parse(fs.readFileSync(file,'utf8')).characters.length).toBe(1);
    const saved = JSON.parse(fs.readFileSync(file,'utf8'));
    assert.equal(saved.readingProgress.paragraphIdx,1);
    assert.equal(saved.characters[0].visualDesign.portraitPrompt,prompt);
    assert.equal(saved.characters[0].name,'林溪');
    assert.ok(saved.characters[0].resolvedAliases.includes('小溪'));
    // A deliberately delayed automatic background must survive changing pages.
    const pending = f.approvedScene(f.approvedBaseProject('江南小巷铺满雨水。\n巷口的门开了。'));
    pending.scenes[0].evidenceRefs = [{paragraphId:'p-0',quote:'江南小巷'}];
    pending.readingPlan.endIdx = 2;
    pending.readingPlan.status = 'draft';
    const plan = f.approveReadingPlan(pending, false);
    assert.equal(f.getReadingAssetQueue(plan)[0]?.id, 'scene-1');
    const queueFile = path.join(work,'queue.inkscene.json');
    fs.writeFileSync(queueFile, JSON.stringify(plan));
    await app.evaluate(({dialog}, filename) => { dialog.showOpenDialog=async()=>({canceled:false,filePaths:[filename]}); }, queueFile);
    await click(page,'打开');
    await expect.poll(() => requests.length).toBe(5);
    await click(page.locator('nav'),'作品编辑');
    await page.getByRole('button',{name:/^场景背景 ·/}).click();
    await page.locator('.asset-gallery button').first().click();
    await expect(dialog.locator('.art-state')).toHaveText('生成中');
    await click(dialog,'更多操作');
    await expect(page.locator('.scenes-page')).toBeVisible();
    await click(page,'设置');
    await page.locator('.developer-tools > summary').click();
    await expect(page.locator('.reference-section')).not.toHaveAttribute('open','');
    await expect(page.locator('.background-busy')).toBeVisible();
    releaseImage();
    await expect(page.locator('.background-busy')).toHaveCount(0);
    await expect(page.locator('.settings-page')).toBeVisible();
    await click(page,'保存');
    await expect(page.locator('.dirty-dot')).toHaveCount(0);
    await expect.poll(()=>JSON.parse(fs.readFileSync(queueFile,'utf8')).scenes[0].image?.meta?.status).toBe('approved');
    assert.equal(requests.length,5);
    // Reopen a missing asset from the shelf without automatic work.
    fs.writeFileSync(queueFile, JSON.stringify(plan));
    await page.reload();
    await page.getByRole('button',{name:'编辑项目《视觉测试》',exact:true}).first().click();
    await page.getByRole('button',{name:/^场景背景 ·/}).click();
    await expect(gallery.locator('.art-state')).toHaveText('未生成');
    assert.equal(requests.length,5);
    await click(page,'优先生成 · 1');
    await expect(gallery.locator('.art-state')).toHaveText('已生成');
    assert.equal(requests.length,6);
    await click(gallery,'重绘');
    await click(dialog,'保留原图');
    await click(dialog,'关闭');
    assert.equal(requests.length,7);
    await page.locator('.editor-tools summary').click();
    await expect(page.locator('nav').getByRole('button',{name:/Ren.Py 工作区/})).toBeVisible();
    // Opening a full-book draft must not start paid work. Verify approval and image recovery.
    const draft = { ...pending, readingMode:'production' };
    assert.equal(f.getReadingAssetQueue(draft).length, 0);
    fs.writeFileSync(queueFile, JSON.stringify(draft));
    await page.reload();
    await click(page,'打开项目');
    await expect(page.getByTestId('production-count')).toContainText('背景 1 张');
    await expect(page.getByTestId('production-count')).toContainText('共 1 张');
    assert.equal(requests.length,7);
    await click(page,'确认批量生成');
    await expect(page.getByText('当前合格画面已准备完成')).toBeVisible();
    assert.equal(requests.length,8);
    await expect(page.locator('.reader-page')).toHaveCount(0);
    await expect.poll(() => page.evaluate(async () => {
      const entries = (await window.inkscene.listWork()).data;
      if (!entries?.length) return null;
      const snapshot = (await window.inkscene.recoverWork(entries[0].key)).data;
      return snapshot?.scenes[0]?.image?.meta?.status;
    })).toBe('approved');
    await page.reload();
    const manageSaved = async () => {
      await click(page,'后台任务');
      await page.locator('.task-drawer .task-recovery summary').click();
    };
    await expect(page.locator('.work-resume')).toHaveCount(0);
    await manageSaved();
    await page.getByRole('button', {name:/恢复处理任务/}).click();
    await expect(page.getByText('当前合格画面已准备完成')).toBeVisible();
    assert.equal(requests.length,8);
    await click(page,'我的书架');
    await manageSaved();
    await page.getByRole('button',{name:/删除任务恢复点/}).click();
    await click(page,'确认删除');
    await expect.poll(() => page.evaluate(async () => (await window.inkscene.listWork()).data.length)).toBe(0);
    await expect(page.locator('.work-resume')).toHaveCount(0);
    assert.ok(fs.existsSync(queueFile));
    console.log({ work, passed:true, requests: requests.length });
  } catch (error) {
    if (page) {
      await page.screenshot({path:path.join(work,'failure.png')}).catch(()=>{});
      console.error(work, (await page.locator('body').innerText().catch(()=> '')).slice(-700));
    }
    throw error;
  } finally {
    releaseImage();
    if (app) await app.close();
    server.close();
  }
}
main().catch(err => { console.error(err); process.exitCode=1; });
