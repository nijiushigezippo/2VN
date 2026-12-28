// Offline desktop regression: real import, background continuation, save and reopen.
const { _electron } = require('@playwright/test');
const fs = require('node:fs/promises');
const path = require('node:path');
const http = require('node:http');
const assert = require('node:assert/strict');
const root = path.resolve(__dirname, '..');
const source = Array.from({ length: 912 }, (_, i) =>
  String(i).padStart(3, '0') + '天空晴朗，雨后的树叶还挂着水珠。'.repeat(5).slice(0, 73) + '。').join('\n');
const sent = [];
const live = process.env.INKSCENE_TEST_PROGRESSIVE_LIVE === '1';
const server = http.createServer(async (request, response) => {
  let raw = '';
  for await (const chunk of request) raw += chunk;
  const body = JSON.parse(raw);
  const system = body.system;
  let reply;
  if (system.includes('全书风格审阅助手')) {
    reply = { genre: '安静的写实叙事', era: '现代日常', region: '江南城镇', rendering: '细腻写实绘画',
      palette: '青灰和浅褐', lighting: '柔和漫射光', texture: '细致的石面与木纹', negativePrompt: '文字和水印', evidenceParagraphIds: ['p-0'] };
  } else if (system.includes('视觉小说场景导演')) {
    const {source:parts}=JSON.parse(body.messages[0].content);
    reply={timeline:[{from:parts[0].id,through:parts.at(-1).id,quote:parts[0].text,kind:'unknown',
      frame:'current',location:'',reason:'只有天气描述，没有确定的地点'}]};
  } else {
    const { source: parts, context } = JSON.parse(body.messages[0].content);
    reply = { facts: [], identities: [], locations: [], checkedParagraphIds: parts.map(p => p.id), shotProposals: [],
      dialogueLines: (context.catalog?.paragraphs || []).map(({ paragraphId, fragments }) =>
        ({ paragraphId, anchors: fragments.flatMap(f => f.anchors) })) };
  }
  sent.push({ stage: system.slice(0, 4), thinking: body.thinking?.type });
  await new Promise(resolve => setTimeout(resolve, sent.length === 8 ? 1200 : 50));
  response.writeHead(200, { 'Content-Type': 'application/json' });
  response.end(JSON.stringify({ content: [{ type: 'text', text: JSON.stringify(reply) }], stop_reason: 'end_turn' }));
});

async function main() {
  const task = path.join(root, '.task');
  await fs.mkdir(task, { recursive: true });
  const profile = await fs.mkdtemp(path.join(task, 'progressive-'));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = 'http://127.0.0.1:' + server.address().port + '/v1';
  await fs.writeFile(path.join(profile, 'settings.json'), JSON.stringify({ schemaVersion: 1, readingEngine: live ? 'live' : 'classic',
    textProvider: { protocol: 'anthropic-messages', model: 'fixture', baseUrl, thinkingMode: 'disabled', maxTokens: 16384 },
    imageProvider: { enabled: ['automatic', 'continuous'].includes(process.env.INKSCENE_TEST_MODE), baseUrl, model: 'fixture' } }));
  const exe = process.argv[2];
  const app = await _electron.launch({ executablePath: exe ? path.resolve(exe) : require('electron'),
    args: exe ? [] : [root], cwd: root, env: { ...process.env, INKSCENE_TEST_USER_DATA: profile,
      APPDATA: profile, LOCALAPPDATA: profile } });
  const page = await app.firstWindow();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.setDefaultTimeout(15000);
  const button = name => page.getByRole('button', { name, exact: true });
  try {
    const file = path.join(profile, 'test.inkscene');
    await app.evaluate(({ dialog }, file) => {
      dialog.showSaveDialog = async () => ({ canceled: false, filePath: file });
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] });
    }, file);
    await page.locator('.bookshelf-page').getByRole('button', { name: '导入小说' }).click();
    const mode = process.env.INKSCENE_TEST_MODE || 'instant';
    if (mode === 'automatic') {
      const txt = path.join(profile,'七万字测试.txt');
      await fs.writeFile(txt,source);
      await page.locator('input[type=file]').setInputFiles(txt);
      await page.getByRole('dialog').waitFor();
      assert.equal(sent.length,0);
      await button('取消').click();
      await app.evaluate(({ dialog }, txt) => {
        dialog.showOpenDialog = async () => ({ canceled: false, filePaths:[txt] });
      },txt);
      await button('自动编码').click();
      await page.getByRole('dialog').waitFor();
      assert.equal(sent.length,0);
      await button('取消').click();
      await app.evaluate(({ dialog }, file) => {
        dialog.showOpenDialog = async () => ({ canceled: false, filePaths:[file] });
      },file);
    }
    await page.locator('.paste-area').fill(source);
    await button('下一步 · 选择模式').click();
    await page.getByRole('dialog').waitFor();
    assert.equal(sent.length,0);
    await page.getByRole('dialog').getByRole('button',{name:'取消'}).click();
    assert.equal(sent.length,0);
    await button('下一步 · 选择模式').click();
    if (mode === 'text') {
      await button('仅导入原文，不启用 AI').click();
      await page.getByText('已保留完整原文', {exact:false}).waitFor();
      await button('保存').click();
      await page.waitForFunction(() => !document.querySelector('.dirty-dot'));
      assert.equal(sent.length,0);
      assert.equal((await page.evaluate(() => window.inkscene.openProject())).data.project.readingMode,'text');
      console.log('text only passed');
      return;
    }
    const radio = label => page.getByRole('radio',{name:new RegExp(label)});
    await radio(mode === 'instant' ? '即读模式' : mode === 'continuous' ? '畅读模式' : '制作模式').check();
    if (mode === 'continuous') {
      assert.equal(await page.getByLabel('后台持续生成全书合格画面').isChecked(), true);
      assert.match(await page.getByRole('dialog').innerText(), /可能产生较高费用/);
    }
    if (mode === 'automatic') {
      await page.getByLabel(/本次全文分析完成后/).check();
      await page.getByLabel(/下次默认选中/).check();
    }
    await page.screenshot({ path: path.join(profile, 'mode-dialog.png') });
    await button('确认并开始').click();
    if (mode === 'cancel-open') {
      await page.waitForFunction(() => document.body.innerText.includes('46 / 912 段'));
      for (let i=0; i<100 && sent.length<8; ++i) await page.waitForTimeout(20);
      assert.equal(sent.length, 8);
      const invalid = path.join(profile, 'bad.inkscene');
      await fs.writeFile(invalid, '{');
      await app.evaluate(({dialog}, invalid) => {
        let first = true;
        dialog.showOpenDialog = async () => {
          if (first) { first = false; return { canceled: true, filePaths: [] }; }
          return { canceled: false, filePaths: [invalid] };
        };
      }, invalid);
      await button('打开').click();
      await button('打开').click();
      await page.locator('.workspace-error').waitFor();
      await page.locator('.workspace-error button').click();
      await app.evaluate(({dialog}, file) => {
        dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] });
      }, file);
    }
    if (mode === 'resume') {
      await page.waitForFunction(() => document.body.innerText.includes('46 / 912 段'), null, {timeout:12000});
      await button('暂停分析').click();
      await page.waitForFunction(async () => {
        const items = (await window.inkscene.listWork()).data;
        return items?.length && (await window.inkscene.recoverWork(items[0].key)).data?.readingPlan.endIdx === 46;
      });
      await page.reload();
      await page.locator('.work-resume summary').click();
      await page.locator('.work-resume button').first().click();
      await button('继续全文分析').click();
    }
    if (mode !== 'instant') {
      if (mode === 'continuous') {
        await button('确认并开始阅读').click();
        await page.locator('.reader-page').waitFor();
        await page.locator('nav').getByRole('button',{name:'作品编辑'}).click();
      } else if (mode === 'automatic') {
        await page.getByText('当前合格画面已准备完成').waitFor({timeout:45000});
      } else {
        await page.getByTestId('production-count').waitFor({timeout:45000});
        await button('确认制作计划').click();
        assert.equal(await page.locator('.reader-page').count(),0);
      }
      await page.getByText('912 / 912 段',{exact:true}).waitFor({timeout:45000});
      await button('保存').click();
      await page.waitForFunction(() => !document.querySelector('.dirty-dot'));
      const loaded = (await page.evaluate(() => window.inkscene.openProject())).data.project;
      assert.equal(loaded.readingMode, mode === 'continuous' ? mode : 'production');
      assert.equal(loaded.continuousArt, mode === 'continuous' ? 'all' : undefined);
      assert.equal(sent.length,mode === 'resume' ? 44 : 43);
      assert.equal(loaded.sceneDirection.length,7);
      if(mode==='production') {
        await page.locator('.editor-tabs').getByRole('button',{name:/场景背景/}).click();
        await button('AI 重新编排场景').click();
        await button('确认重新编排').click();
        await button('确认制作计划').waitFor({timeout:45000});
        await button('确认制作计划').click();
        assert.equal(sent.length,57);
        assert.ok(sent.slice(43).every(row=>row.stage==='你是视觉'));
        await button('场景关联').click();
        await page.getByText(/预计背景覆盖/).waitFor();
        await page.getByText(/未达到 95%/).waitFor();
        await page.getByRole('dialog').getByRole('button',{name:'关闭'}).first().click();
      }
      assert.equal(loaded.readingPlan.status,'approved');
      assert.equal(loaded.storyState.bookPreparation.pending.length,0);
      assert.equal(loaded.readingProgress.paragraphIdx,0);
      assert.equal(loaded.novel.fullText,source);
      const beforeSwitch = sent.length;
      await page.getByTitle('切换阅读模式').click();
      await radio('即读模式').check();
      await button('确认切换').click();
      await button('即读模式 ▾').waitFor();
      assert.equal(sent.length,beforeSwitch);
      await page.waitForFunction(async () => {
        const items = (await window.inkscene.listWork()).data;
        if (!items?.length) return false;
        return (await window.inkscene.recoverWork(items[0].key)).data?.readingMode === 'instant';
      });
      if (mode === 'automatic') {
        await button('保存').click();
        await page.waitForFunction(() => !document.querySelector('.dirty-dot'));
        await page.reload();
        await page.locator('.bookshelf-page').getByRole('button', { name:'导入小说' }).click();
        await page.locator('.paste-area').fill('第二篇测试文本。');
        await button('下一步 · 选择模式').click();
        assert.equal(await radio('制作模式').isChecked(),true);
        assert.equal(await page.getByLabel(/本次全文分析完成后/).isChecked(),false);
        assert.equal(sent.length,beforeSwitch);
      }
      assert.deepEqual(errors,[]);
      console.log({mode,requests:sent.length,profile});
      return;
    }
    await page.getByText(/已核对 1\/7 个窗口/).waitFor();
    assert.equal(sent.length, 7);
    await button('确认并开始阅读').click();
    if (live) {
      await page.locator('.story-stage.mounted').waitFor({timeout:45000});
      const runtime = path.join(profile, 'runtime-reader');
      const read = name => fs.readFile(name, 'utf8').then(JSON.parse).catch(() => null);
      let heartbeat;
      for (let poll = 0; poll < 240 && !heartbeat?.pid; poll++) {
        await page.waitForTimeout(250);
        const last = await read(path.join(runtime, 'last-reader.json'));
        if (last) heartbeat = await read(path.join(runtime, last.projectKey,
          last.scriptVersion + '-' + last.source, 'inkscene-reader-heartbeat.json'));
      }
      assert.ok(heartbeat?.pid, 'native heartbeat');
      const recovered = await page.evaluate(() => window.inkscene.liveReaderRecovery());
      assert.equal(recovered.data?.readingPlan.endIdx, 201);
      assert.equal(recovered.data?.readingPlan.status, 'approved');
      assert.equal(recovered.data?.novel.fullText, source);
      assert.equal(sent.length, 13);
      assert.deepEqual(errors, []);
      console.log(JSON.stringify({ ok: true, native: true, openingRequests: 7, verified: 2, profile }));
      return;
    }
    await page.locator('.reader-page').waitFor();
    await page.locator('.reader-status-progress').waitFor();
    await button('暂停自动生成').click();
    await button('继续自动生成').waitFor();
    const paused = sent.length;
    await page.waitForTimeout(1400);
    assert.equal(sent.length, paused);
    await button('继续自动生成').click();
    await page.locator('.reader-status-panel').getByText(/已准备.*201/).waitFor();
    await page.waitForTimeout(350);
    assert.ok(sent.length <= 14, 'do not request the third window while on the opening paragraph');
    assert.ok(sent.every(request => request.thinking === 'disabled'));
    const completed = sent.length;
    await button('保存').click();
    await page.waitForFunction(() => !document.querySelector('.dirty-dot'));
    await button('打开').click();
    await page.locator('.reader-status-panel').getByText(/已准备.*201/).waitFor();
    const result = await page.evaluate(() => window.inkscene.openProject());
    assert.equal(result.ok, true, result.error);
    const project = result.data.project;
    assert.equal(project.novel.fullText, source);
    assert.equal(project.readingPlan.status, 'approved');
    assert.equal(project.readingPlan.endIdx, 201);
    assert.equal(project.storyState.bookPreparation.pending.length, 5);
    assert.equal(project.sceneDirection.length,2);
    assert.equal(sent.length, completed);
    assert.deepEqual(errors, []);
    console.log(JSON.stringify({ ok: true, openingRequests: 7, requestsIncludingPause: sent.length,
      windows: 7, verified: 2, restored: true, profile }));
  } catch (error) {
    console.error(JSON.stringify({ sent, errors, body: (await page.locator('body').innerText()).slice(-1200) }));
    throw error;
  } finally {
    if (live) {
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.restore());
      const stop = page.locator('.story-stage header button').first();
      if (await stop.count()) {
        await stop.click();
        await page.locator('.story-stage').waitFor({state:'hidden'});
      }
    }
    await app.close();
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; }).finally(() => server.close());
