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
  const book=f.approvedStyle(f.baseProject('他走进山庄。\n风停了。\n木屋的门缝透出暖光。\n她点头。\n他们终于到达了林场。\n入夜了。'));
  book.scenes=['山庄','木屋','林场'].map((location,index)=>({
    id:'scene-'+index,type:'background',location,narrativeFrame:'current',settingRole:'establish',
    paragraphStartIdx:index*2,paragraphEndIdx:index*2+2,
    evidenceRefs:[{paragraphId:'p-'+index*2,quote:book.novel.paragraphs[index*2].text}]
  }));
  fs.writeFileSync(path.join(dir,'settings.json'),JSON.stringify({schemaVersion:1,
    textProvider:{protocol:'openai-chat',model:'fixture',baseUrl:'http://127.0.0.1:9010/v1'}}));
  console.log(dir);
  book.readingPlan.paused=true;
  const file = path.join(dir,'sample.inkscene.json');
  fs.writeFileSync(file,JSON.stringify(book));
  const env={...process.env,INKSCENE_TEST_USER_DATA:dir,APPDATA:dir,LOCALAPPDATA:dir};
  const app=await _electron.launch({executablePath:path.resolve(process.argv[2]),env,cwd:root});
  try {
    await app.evaluate(()=>{
      globalThis.queries=[];
      globalThis.fetch=async(url,init)=>{
        if(!String(url).endsWith('/chat/completions'))throw Error('unexpected network');
        const messages=JSON.parse(init.body).messages;
        const {candidates}=JSON.parse(messages.at(-1).content);
        globalThis.queries.push(candidates.map(c=>c.id));
        const content=JSON.stringify({rows:candidates.map(c=>({...c,verdict:'place'}))});
        return Response.json({choices:[{message:{content},finish_reason:'stop'}]});
      };
    });
    const page=await app.firstWindow();
    page.setDefaultTimeout(8000);
    const errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    await app.evaluate(({dialog},file)=>{dialog.showOpenDialog=async()=>({canceled:false,filePaths:[file]});},file);
    const btn=name=>page.getByRole('button',{name,exact:true});
    await btn('打开项目').click();
    await page.getByRole('button',{name:/^场景背景 ·/}).click();
    await btn('场景关联').click();
    await expect(page.locator('dialog')).toContainText('专属背景覆盖');
    await btn('关闭').click();
    await btn('场景复核与补图').click();
    await expect(page.locator('dialog')).toContainText('最多补图 2 张');
    await btn('用 AI 复核全书场景').click();
    await expect(page.locator('dialog')).toContainText('建议新增 1 处转场');
    await page.screenshot({path:path.join(dir,'review.png')});
    await btn('应用场景复核（不作画）').click();
    await expect(page.locator('dialog')).toContainText('最多补图 3 张');
    await btn('关闭').click();
    await btn('保存').click();
    await expect(page.locator('.save-toast').filter({hasText:'已保存'})).toBeVisible();
    const saved=JSON.parse(fs.readFileSync(file));
    assert.equal(saved.scenes[1].settingReview.verdict,'place');
    assert.equal(saved.scenes[1].image,null);
    assert.deepEqual(await app.evaluate(()=>globalThis.queries),[['scene-1']]);
    assert.deepEqual(errors,[]);
    console.log('PASS gallery, review subset, preview, apply, repair count, save');
  } finally { await app.close(); }
}
run().catch(e=>{console.error(e);process.exitCode=1});
