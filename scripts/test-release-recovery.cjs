// Offline release checks using a private Electron profile and the bundled Ren'Py reader.
const { _electron, expect } = require('@playwright/test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const root = path.resolve(__dirname, '..');
const exe = process.argv[2];

async function main() {
  fs.mkdirSync(path.join(root, '.task'), {recursive:true});
  const profile = fs.mkdtempSync(path.join(root, '.task/release-check-'));
  const fixture = path.join(profile, 'fixture.cjs');
  require('esbuild').buildSync({entryPoints:[path.join(root,'src/shared/project-utils.ts')],
    outfile: fixture, platform:'node', bundle:true});
  const { createProject } = require(fixture);
  const launch = () => _electron.launch({executablePath:exe ? path.resolve(exe) : require('electron'),
    args:exe ? [] : [root], cwd:root, env:{...process.env, INKSCENE_TEST_USER_DATA:profile, APPDATA:profile, LOCALAPPDATA:profile}});
  const read = f => {try {return JSON.parse(fs.readFileSync(f,'utf8'))} catch {return null}};
  const runtime = path.join(profile,'runtime-reader');
  const errors = [];
  let app, page, sid;
  const button = name => page.getByRole('button',{name,exact:true});
  const start = async () => {
    app = await launch();
    page = await app.firstWindow();
    page.setDefaultTimeout(10000);
    page.on('pageerror', e => errors.push(e.message));
    page.on('dialog', d => d.accept().catch(()=>{}));
  };
  const stop = async () => {
    if (sid) await page.evaluate(id=>window.inkscene.liveReaderStop(id),sid);
    sid = null;
  };
  const heartbeat = async previous => {
    let beat, last;
    await expect.poll(() => {
      last = read(path.join(runtime,'last-reader.json'));
      beat = last && read(path.join(runtime,last.projectKey,last.scriptVersion+'-'+last.source,'inkscene-reader-heartbeat.json'));
      return !!(beat?.sessionId && beat.sessionId !== previous?.sessionId);
    },{timeout:55000}).toBe(true);
    return beat;
  };
  try {
    await start();
    const book = createProject('第一章 开场\n第一句。\n第二句。\n第三句。\n第四句。\n第五句。','副本检查');
    book.readingMode = 'instant';
    const files = ['a.inkscene','b.inkscene'].map(f=>path.join(profile,f));
    await app.evaluate(({dialog},files)=>{
      const picks = [...files];
      dialog.showSaveDialog = async()=>({canceled:false,filePath:picks.shift()});
      dialog.showOpenDialog = async()=>({canceled:false,filePaths:[files[0]]});
    },files);
    const [a,b] = await page.evaluate(async p=>{
      const api = window.inkscene;
      const saved = await api.saveProject(p,false);
      const copy = await api.saveProject({...p,name:'独立副本'},true);
      if (!saved.ok || !copy.ok) throw Error('save failed');
      const entries = (await api.listRecentProjects()).data;
      const books = [];
      for (const item of entries.reverse()) {
        const q = (await api.openRecentProject(item.id)).data.project;
        await api.checkpointWork(q);
        books.push(q);
      }
      return books;
    },book);
    assert.notEqual(a.instanceId,b.instanceId);
    assert.equal(await page.evaluate(async()=> (await window.inkscene.listWork()).data.length),2);
    const nativeStart = async p=>{
      const session = await page.evaluate(p=>window.inkscene.liveReaderStart(p),{...p,
        readingProgress:{paragraphIdx:4,timestamp:new Date().toISOString()}});
      assert.ok(session.ok,session.error);
      sid = session.data.sessionId;
    };
    await nativeStart(b);
    const first = await heartbeat();
    assert.equal(first.ordinal,4);
    await stop();
    assert.equal(await page.evaluate(async p=>(await window.inkscene.liveReaderRecovery(p)).data,a),null);
    await nativeStart(a);
    const second = await heartbeat(first);
    assert.equal(second.ordinal,4);
    await stop();
    await button('打开项目').click();
    await expect(page.getByTestId('reading-open-engine')).toBeVisible();
    await expect(page.getByRole('dialog',{name:'选择阅读版本'})).toHaveCount(0);
    await page.getByTestId('reading-open-engine').click();
    const third = await heartbeat(second);
    assert.equal(third.ordinal,4);
    assert.equal(third.furthestOrdinal,4);
    await app.evaluate(({BrowserWindow}) => BrowserWindow.getAllWindows()[0].restore());
    await page.waitForSelector('.story-stage.mounted',{timeout:15000});
    await page.evaluate(()=>window.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape'})));
    await expect(page.locator('.story-stage')).toHaveCount(0,{timeout:10000});
    await expect(page.locator('.live-reader-panel')).toHaveCount(0);
    await page.waitForTimeout(1300);
    await app.close();
    console.log('PASS native fork and transparent resume',profile);
    fs.writeFileSync(path.join(profile,'settings.json'),JSON.stringify({schemaVersion:1,readingEngine:'classic'}));
    await start();
    const long = createProject('雨点沿着窗框往下淌。'.repeat(700),'长段进度');
    long.readingMode = 'text';
    const file = path.join(profile,'long.inkscene.json');
    fs.writeFileSync(file,JSON.stringify(long));
    await app.evaluate(({dialog},file)=>{dialog.showOpenDialog = async()=>({canceled:false,filePaths:[file]});},file);
    await button('打开项目').click();
    await page.getByTestId('reading-open-engine').click();
    await expect(page.locator('.progress-text')).toContainText('0%');
    for(let i=0;i<4;i++) await page.getByRole('button',{name:/下一段/}).click();
    await expect(page.locator('.progress-text')).toContainText('5%');
    await expect.poll(()=>read(path.join(profile,'recent-projects.json'))?.[0]?.position?.liveSourceStart).toBe(360);
    await page.locator('nav').getByRole('button',{name:'我的书架'}).click();
    await button('管理《长段进度》').click();
    await page.screenshot({path:path.join(profile,'book.png')});
    await page.keyboard.press('Escape');
    await page.reload();
    await page.locator('.wide-play').first().click();
    await page.locator('.story-options .suggested').click();
    await expect(page.locator('.progress-text')).toContainText('5%');
    await button('保存').click();
    await expect.poll(()=>read(file)?.readingProgress?.liveSourceStart).toBe(360);
    await page.locator('nav').getByRole('button',{name:'我的书架'}).click();
    await button('进入故事《长段进度》').click();
    await page.locator('.story-options').getByRole('button',{name:/从头开始|重新体验/}).click();
    await expect(page.locator('.progress-text')).toContainText('0%');
    await page.locator('nav').getByRole('button',{name:'我的书架'}).click();
    await button('章节目录').click();
    const chapters = page.getByRole('dialog',{name:'章节目录'});
    await expect(chapters).toBeVisible();
    await chapters.locator('.recovery-options button').first().click();
    await expect(page.locator('.progress-text')).toContainText('0%');
    await page.locator('nav').getByRole('button',{name:'我的书架'}).click();
    const copy = page.locator('.shelf-entry').filter({has:page.locator('[title$="b.inkscene"]')});
    await copy.getByRole('button',{name:/管理《/}).click();
    await expect(page.locator('.book-actions small')).toHaveText('b.inkscene');
    await page.getByRole('dialog').getByRole('button',{name:/删除作品/}).click();
    await button('从书库移除').click();
    await expect(copy).toHaveCount(0);
    assert.ok(files.every(file=>fs.existsSync(file)));
    assert.deepEqual(errors,[]);
    console.log('PASS classic 78 segments, shelf, transparent progress recovery, restart');
  } catch (error) {
    console.error(error, profile, errors, (await page?.locator('body').innerText().catch(()=>''))?.slice(0,550));
    throw error;
  } finally {
    await stop().catch(()=>{});
    await app?.close().catch(()=>{});
  }
}
main().catch(e=>{console.error(e); process.exitCode=1});
