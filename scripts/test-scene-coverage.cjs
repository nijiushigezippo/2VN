// Offline smoke test. Only disposable fixture images in a private profile.
const { _electron, expect } = require('@playwright/test');
const fs = require('node:fs'), path = require('node:path'), assert = require('node:assert/strict');
async function run() {
  const root = path.resolve(__dirname,'..');
  fs.mkdirSync(path.join(root,'.task'),{recursive:true});
  const dir = fs.mkdtempSync(path.join(root,'.task/coverage-smoke-'));
  const mod = path.join(dir,'fixture.cjs');
  require('esbuild').buildSync({stdin:{contents:"export * from './tests/helpers/visual-fixture';",resolveDir:root},
    bundle:true, platform:'node',outfile:mod});
  const f = require(mod);
  const book=f.approvedStyle(f.baseProject(['天光渐暗。','街上起了风。','我走进木屋。',
    ...Array(13).fill('木门前很安静。')].join('\n')));
  book.analysisHistory=[{timestamp:'',chunkStartIdx:0,chunkEndIdx:16,success:true,errorMessage:null,sceneDisposition:'unknown'}];
  book.readingMode='continuous';
  book.continuousArt='all';
  Object.assign(book.readingPlan,{status:'approved',approvedAt:new Date().toISOString(),startIdx:0,endIdx:16,
    styleVersion:book.visualStyle.version,backgroundRuleVersion:4});
  const endpoint='http://127.0.0.1:9010/v1';
  fs.writeFileSync(path.join(dir,'settings.json'),JSON.stringify({schemaVersion:1,
    textProvider:{protocol:'openai-chat',model:'fixture',baseUrl:endpoint},
    imageProvider:{protocol:'openai-images',enabled:true,model:'fixture-image',baseUrl:endpoint}}));
  console.log(dir);
  book.readingPlan.paused=true;
  const file = path.join(dir,'sample.inkscene.json');
  fs.writeFileSync(file,JSON.stringify(book));
  const env={...process.env,INKSCENE_TEST_USER_DATA:dir,APPDATA:dir,LOCALAPPDATA:dir};
  const app=await _electron.launch({executablePath:path.resolve(process.argv[2]),env,cwd:root});
  try {
    await app.evaluate(({},png)=>{
      globalThis.queries=[];
      globalThis.fetch=async(url,init)=>{
        const req=JSON.parse(init.body);
        if(!req.messages) {
          globalThis.queries.push('image');
          return Response.json({data:[{b64_json:png}]});
        }
        const [system,user]=req.messages.map(m=>m.content);
        let result;
        if(system.includes('原文核对员')) {
          globalThis.queries.push('review');
          result={reviews:[{id:'scene-2970',matchesSource:true}]};
        } else {
          globalThis.queries.push('draft');
          result={environments:[{sceneId:'scene-2970',environment:{
            description:'木屋内木门敞开，石墙纹理清晰',layout:'木门位于石墙正中，地面向内延伸',
            camera:'平视中景广角',ambient:'安静清幽',objects:['木门'],timeOfDay:'不明',lighting:'柔和自然光',
            weather:'不明',materials:['木材','石材']}}]};
        }
        return Response.json({choices:[{message:{content:JSON.stringify(result)},finish_reason:'stop'}]});
      };
    },f.PNG_A.split(',')[1]);
    const page=await app.firstWindow();
    page.setDefaultTimeout(8000);
    const errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    await app.evaluate(({dialog},file)=>{dialog.showOpenDialog=async()=>({canceled:false,filePaths:[file]});},file);
    const btn=name=>page.getByRole('button',{name,exact:true});
    await btn('打开项目').click();
    const dialog=page.locator('dialog');
    const calls=()=>app.evaluate(()=>globalThis.queries);
    await page.getByRole('button',{name:/^场景背景 ·/}).click();
    await btn('场景关联').click();
    await expect(dialog).toContainText('安全图 16 页');
    await expect(dialog).toContainText('连续使用安全图至少 8 页');
    await btn('关闭').click();
    await btn('一键修复').click();
    await expect(dialog).toContainText('1 处为原文补景');
    await expect(dialog).toContainText('最多生成 1 张');
    assert.deepEqual(await calls(),[]);
    await btn('开始智能修复').click();
    await expect(dialog).toContainText('已补齐 1 张');
    assert.deepEqual(await calls(),['draft','review','image']);
    await btn('完成').click();
    await btn('场景关联').click();
    await expect(dialog).toContainText('安全图 3 页');
    await btn('关闭').click();
    await btn('保存').click();
    await expect(page.locator('.save-toast').filter({hasText:'已保存'})).toBeVisible();
    const saved=JSON.parse(fs.readFileSync(file));
    assert.equal(saved.scenes.length,1);
    assert.equal(saved.scenes[0].location,'木屋');
    assert.equal(saved.scenes[0].image.meta.status,'approved');
    await btn('一键修复').click();
    await expect(btn('开始智能修复')).toBeDisabled();
    assert.deepEqual(errors,[]);
    console.log('PASS coverage, draft, review, image, save and repeat scan');
  } finally { await app.close(); }
}
run().catch(e=>{console.error(e);process.exitCode=1});
