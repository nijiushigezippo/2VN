// Packaged desktop, private user directory, deliberately no model credentials.
const { _electron, expect } = require('@playwright/test');
const fs = require('node:fs'), path = require('node:path'), assert = require('node:assert/strict');
const root = path.resolve(__dirname,'..');
async function main() {
  fs.mkdirSync(path.join(root,'.task'),{recursive:true});
  const dir = fs.mkdtempSync(path.join(root,'.task/timeline-'));
  const entry = path.join(dir,'fixture.cjs');
  require('esbuild').buildSync({ stdin: { contents:
    "export * from './src/shared/schema'; export * from './tests/helpers/visual-fixture';", resolveDir:root },
    platform:'node',bundle:true,outfile:entry });
  const f = require(entry);
  const book = f.approvedStyle(f.baseProject('她走进档案室。\n灯还亮着。\n她走进会客厅。\n他在等她。\n她回到档案室。\n她展开纸条。'));
  book.readingMode = 'instant';
  book.readingPlan.paused = true;
  book.readingProgress.paragraphIdx = 5;
  book.scenes = ['档案室','会客厅'].map((name,i)=>f.SceneSchema.parse({
    id:'scene-'+i,location:name,narrativeFrame:'current',paragraphStartIdx:2*i,paragraphEndIdx:2*i+2,
    prompt:name,promptStatus:'approved',image:{dataUrl:i?f.PNG_B:f.PNG_A},
    evidenceRefs:[{paragraphId:'p-'+2*i,quote:'她走进'+name}]
  }));
  const file = path.join(dir,'old.inkscene.json');
  fs.writeFileSync(file,JSON.stringify(book));
  const env = {...process.env, INKSCENE_TEST_USER_DATA:dir, APPDATA:dir, LOCALAPPDATA:dir};
  const app = await _electron.launch({executablePath:path.resolve(process.argv[2]),env,cwd:root});
  try {
    const page = await app.firstWindow();
    page.setDefaultTimeout(12000);
    const errors = [];
    page.on('pageerror',e=>errors.push(e.message));
    const click = name=>page.getByRole('button',{name,exact:true}).click();
    await app.evaluate(({dialog},target)=>{dialog.showOpenDialog=async()=>({canceled:false,filePaths:[target]});},file);
    await click('打开项目');
    await click('一键修复');
    await expect(page.locator('dialog')).toContainText('仅在本地恢复场景关联');
    await click('开始智能修复');
    await click('完成');
    await expect(page.getByTestId('repair-result')).toContainText('本地恢复 1 处');
    await click('保存');
    await expect(page.locator('.save-toast').filter({hasText:'已保存'})).toBeVisible();
    const saved = JSON.parse(fs.readFileSync(file));
    assert.equal(saved.readingProgress.paragraphIdx,5);
    assert.equal(saved.sceneTimeline.spans.at(-1).sceneId,'scene-0');
    assert.equal(saved.sceneReturns.length,1);
    assert.deepEqual(saved.scenes.map(s=>s.image.dataUrl),book.scenes.map(s=>s.image.dataUrl));
    await click('一键修复');
    await expect(page.locator('dialog')).toContainText('无需自动修复');
    await expect(page.locator('dialog')).not.toContainText('可恢复到');
    assert.deepEqual(errors,[]);
    console.log('PASS timeline-only repair, no model, images and progress preserved, persisted and rescanned');
  } finally { await app.close(); }
}
main().catch(e=>{console.error(e);process.exitCode=1;});
