// Offline smoke test. Only disposable fixture images in a private profile.
const { _electron, expect } = require('@playwright/test');
const fs = require('node:fs'), path = require('node:path'), assert = require('node:assert/strict');
async function run() {
  const root = path.resolve(__dirname,'..');
  fs.mkdirSync(path.join(root,'.task'),{recursive:true});
  const dir = fs.mkdtempSync(path.join(root,'.task/portrait-usage-'));
  const mod = path.join(dir,'fixture.cjs');
  require('esbuild').buildSync({stdin:{contents:"export * from './tests/helpers/visual-fixture';",resolveDir:root},
    bundle:true, platform:'node',outfile:mod});
  const f = require(mod);
  const book = f.approvedBaseProject('林溪站在窗前。\n风停了。');
  book.characters[0].basePortrait.meta.approvalMode = 'reading-plan';
  book.readingPlan.paused = true;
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
    await expect(page.locator('.portrait-usage')).toContainText('有图未安排 1 人');
    await page.getByLabel('筛选立绘用途').selectOption('unused');
    await btn('检查闲置立绘').click();
    await expect(btn('移除所选 · 0')).toBeDisabled();
    await page.locator('.portrait-list input').check();
    page.once('dialog',d=>d.dismiss());
    await btn('移除所选 · 1').click();
    await expect(page.locator('.portrait-list')).toBeVisible();
    page.once('dialog',d=>d.accept());
    await btn('移除所选 · 1').click();
    await expect(page.locator('.portrait-usage')).toContainText('有图未安排 0 人');
    await page.getByLabel('筛选立绘用途').selectOption('idle');
    await expect(page.locator('.portrait-note')).toContainText('暂无有效对白');
    await btn('保存').click();
    await expect(page.locator('.save-toast').filter({hasText:'已保存'})).toBeVisible();
    const saved=JSON.parse(fs.readFileSync(file));
    assert.equal(saved.characters[0].basePortrait,null);
    assert.equal(saved.characters[0].name,book.characters[0].name);
    assert.equal(saved.characters[0].visualDesign.version,book.characters[0].visualDesign.version);
    assert.equal(saved.readingProgress.paragraphIdx,book.readingProgress.paragraphIdx);
    assert.deepEqual(errors,[]);
    console.log('PASS portrait gallery, filter, cancellation, confirmed cleanup, save');
  } finally { await app.close(); }
}
run().catch(e=>{console.error(e);process.exitCode=1});
