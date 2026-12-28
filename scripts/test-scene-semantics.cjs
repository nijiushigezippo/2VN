// Offline smoke test. Only disposable fixture images in a private profile.
const { _electron, expect } = require('@playwright/test');
const fs = require('node:fs'), path = require('node:path'), assert = require('node:assert/strict');
async function run() {
  const root = path.resolve(__dirname,'..');
  fs.mkdirSync(path.join(root,'.task'),{recursive:true});
  const dir = fs.mkdtempSync(path.join(root,'.task/scene-check-'));
  const mod = path.join(dir,'fixture.cjs');
  require('esbuild').buildSync({stdin:{contents:"export * from './tests/helpers/visual-fixture';",resolveDir:root},
    bundle:true, platform:'node',outfile:mod});
  const f = require(mod);
  const quote='她跪在停车场附近的一座桥下';
  const book=f.approvedStyle(f.baseProject('他走进办公室。\n十年前，他站在学校门口。\n'+quote+'。\n她看着车流。\n回到现实。'));
  book.storyState={identities:[],conflicts:[],facts:[],windows:[{start:0,end:5,fingerprint:'demo',reports:[{
    stage:'facts',attempts:1,cached:false,elapsedMs:1,requests:1,estimated:false,inputTokens:0,outputTokens:0,
    status:'degraded',locationRejections:[{paragraphId:'p-2',through:'p-3',quote,location:'停车场附近的桥下',code:'location_not_in_quote'}]
  }]}]};
  book.readingPlan.paused=true;
  const file = path.join(dir,'sample.inkscene.json');
  fs.writeFileSync(file,JSON.stringify(book));
  const env={...process.env,INKSCENE_TEST_USER_DATA:dir,APPDATA:dir,LOCALAPPDATA:dir};
  const app=await _electron.launch({executablePath:path.resolve(process.argv[2]),env,cwd:root});
  try {
    const page=await app.firstWindow();
    page.setDefaultTimeout(8000);
    const errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    await app.evaluate(({dialog},file)=>{dialog.showOpenDialog=async()=>({canceled:false,filePaths:[file]});},file);
    const btn=name=>page.getByRole('button',{name,exact:true});
    await btn('打开项目').click();
    await page.getByRole('button',{name:/^场景背景 ·/}).click();
    await btn('场景关联').click();
    await expect(page.locator('dialog')).toContainText('可从原文恢复');
    await btn('关闭').click();
    await btn('一键修复').click();
    await expect(page.locator('dialog')).toContainText('待补 1 张');
    await expect(page.locator('dialog input')).toHaveCount(0);
    await btn('关闭').click();
    await btn('场景复核与补图').click();
    await btn('只修复时间线（本地）').click();
    await expect(page.locator('.editor-caption')).toContainText('停车场附近的一座桥下');
    await btn('保存').click();
    await expect(page.locator('.save-toast').filter({hasText:'已保存'})).toBeVisible();
    const saved=JSON.parse(fs.readFileSync(file));
    assert.equal(saved.scenes.length,1);
    assert.equal(saved.scenes[0].narrativeFrame,'flashback');
    assert.equal(saved.scenes[0].image,null);
    assert.equal(saved.readingProgress.paragraphIdx,book.readingProgress.paragraphIdx);
    await btn('场景复核与补图').click();
    await expect(page.locator('dialog')).toContainText('最多补图 1 张');
    await expect(btn('只修复时间线（本地）')).toHaveCount(0);
    assert.deepEqual(errors,[]);
    console.log('PASS scene inspector, repair preview, optional generation, local recovery, persistence');
  } finally { await app.close(); }
}
run().catch(e=>{console.error(e);process.exitCode=1});
