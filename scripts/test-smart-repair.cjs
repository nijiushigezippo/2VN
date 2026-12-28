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
  const book=f.approvedScene(f.approvedStyle(f.baseProject('他们走进江南小巷。\n天阴了。\n旧宅的门缝透出暖光。\n她点头。')));
  book.scenes[0].presentCharacters=[];
  book.scenes[0].evidenceRefs=[{paragraphId:'p-0',quote:'走进江南小巷'}];
  book.scenes.push({id:'scene-3',type:'background',location:'旧宅',narrativeFrame:'current',settingRole:'establish',
    paragraphStartIdx:2,paragraphEndIdx:4,evidenceRefs:[{paragraphId:'p-2',quote:'旧宅的门缝透出暖光'}]});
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
      const gate=new Promise(resolve=>globalThis.releaseScene=resolve);
      globalThis.fetch=async(url,init)=>{
        const req=JSON.parse(init.body);
        if(!req.messages) {
          globalThis.queries.push('image');
          return Response.json({data:[{b64_json:png}]});
        }
        const [system,user]=req.messages.map(m=>m.content);
        let result;
        if(system.includes('场景校对员')) {
          globalThis.queries.push('scene');
          await gate;
          result={rows:JSON.parse(user).candidates.map(c=>({...c,verdict:'place'}))};
        } else if(system.includes('原文核对员')) {
          globalThis.queries.push('review');
          result={reviews:[{id:'scene-3',matchesSource:true}]};
        } else {
          globalThis.queries.push('draft');
          result={environments:[{sceneId:'scene-3',environment:{
            description:'旧宅内木门敞开，石墙纹理清晰',layout:'木门位于石墙正中，地面向内延伸',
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
    await btn('一键修复').click();
    await expect(dialog).toContainText('自动核对 1 处地点');
    await expect(dialog.locator('input,select')).toHaveCount(0);
    await expect(dialog).toContainText('最多生成 1 张');
    assert.deepEqual(await calls(),[]);
    await btn('开始智能修复').click();
    await expect.poll(calls).toEqual(['scene']);
    await btn('后台运行').click();
    await btn('修复进度').click();
    await btn('暂停修复').click();
    await app.evaluate(()=>globalThis.releaseScene());
    await expect(dialog).toContainText('修复已停止');
    await btn('关闭').click();
    await btn('保存').click();
    await expect(page.locator('.save-toast').filter({hasText:'已保存'})).toBeVisible();
    assert.deepEqual(JSON.parse(fs.readFileSync(file)).repairJob.remaining,['scene-1']);
    await btn('一键修复').click();
    await btn('继续修复').click();
    await expect(dialog).toContainText('新发现 1 处背景');
    assert.deepEqual(await calls(),['scene','image']);
    await btn('查看待处理项').click();
    await btn('确认追加补图').click();
    await expect(dialog).toContainText('已补齐 1 张');
    await btn('完成').click();
    await btn('一键修复').click();
    await expect(dialog).toContainText('100%');
    await expect(btn('开始智能修复')).toBeDisabled();
    assert.deepEqual(await calls(),['scene','image','draft','review','image']);
    assert.deepEqual(errors,[]);
    console.log('PASS no-cost scan, background, pause, resume, extra consent, reviewed image, final verification');
  } finally { await app.close(); }
}
run().catch(e=>{console.error(e);process.exitCode=1});
