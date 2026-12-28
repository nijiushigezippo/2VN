// Offline Electron checks, isolated user data and test-only matting worker.
const { _electron, expect } = require('@playwright/test');
const fs=require('node:fs'),path=require('node:path'),http=require('node:http'),assert=require('node:assert/strict');
const {launchEnv}=require('./portrait-matting/qa-harness.cjs');
const root=path.resolve(__dirname,'..');
async function main(){
  fs.mkdirSync(path.join(root,'.task'),{recursive:true});
  const dir=fs.mkdtempSync(path.join(root,'.task/desktop-0110-'));
  const mod=path.join(dir,'fixtures.cjs');
  require('esbuild').buildSync({stdin:{contents:
    "export * from './src/shared/schema'; export * from './src/shared/reading-flow'; export * from './src/main/project-bundle';export * from './tests/helpers/visual-fixture';export * from './src/shared/portrait-cutout';",resolveDir:root},
    bundle:true,platform:'node',outfile:mod});
  const f=require(mod),filename=path.join(dir,'gallery.inkscene');
  const big=f.approvedBaseProject('林溪推开窗户。\n走廊空无一人。');
  const data='data:image/png;base64,'+Buffer.concat([Buffer.from(f.PNG_A.split(',')[1],'base64'),Buffer.alloc(60000)]).toString('base64');
  const example=big.characters[0];
  example.basePortrait.dataUrl=data;
  example.basePortrait.cutout=undefined;
  example.basePortrait.meta.identityFingerprint=f.assetSourceFingerprint(data);
  big.characters=Array.from({length:126},(_,i)=>({...example,id:'char-'+i,name:'角色'+i,aliases:[]}));
  big.readingMode='continuous';
  await f.writeProjectBundle(filename,big);
  const fixture=f.approvedStyle(f.baseProject('画龙打开木门，提到了小贩、江南小巷和旧宅。\n木桌上的钥匙。'));
  const id='char-hualong';
  fixture.characters=[f.CharacterSchema.parse({id,name:'画龙'})];
  const evidence={paragraphId:'p-0',quote:'画龙'};
  fixture.storyState={facts:[],conflicts:[],identities:[{characterId:id,presence:'present',evidence,provisional:false,appearance:[]}],
    windows:[{start:0,end:2,fingerprint:'legacy',reports:[{stage:'design',targetId:id,status:'failed',failure:'format',
      reason:'立绘草稿未通过原文核对。',attempts:2,requests:4,elapsedMs:0,estimated:false,cached:false,inputTokens:0,outputTokens:0}]}],
    bookPreparation:{totalWindows:1,sourceFingerprint:f.bookSourceFingerprint(fixture),pending:[],visualReviews:{},
      sourceChecks:[{start:0,end:2,facts:true,identity:true,coverage:true,closeups:true}]}};
  fixture.scenes=[f.SceneSchema.parse({id:'scene-1',type:'illustration',closeup:true,paragraphStartIdx:1,paragraphEndIdx:2,
    evidenceRefs:[{paragraphId:'p-1',quote:'木桌上的钥匙'}]})];
  const extra=f.approvedScene(fixture).scenes.at(-1);
  fixture.scenes.push(f.SceneSchema.parse({...extra,id:'scene-2',narrativeFrame:'mentioned',promptStatus:'unreviewed',
    presentCharacters:[],evidenceRefs:[{paragraphId:'p-0',quote:'江南小巷'}]}),
    f.SceneSchema.parse({id:'scene-3',type:'background',location:'旧宅',narrativeFrame:'mentioned',
      paragraphStartIdx:0,paragraphEndIdx:1,evidenceRefs:[{paragraphId:'p-0',quote:'旧宅'}]}));
  const mention='char-mention';
  fixture.characters.push(f.CharacterSchema.parse({id:mention,name:'小贩'}));
  fixture.storyState.identities.push({characterId:mention,presence:'mentioned',provisional:true,
    evidence:{paragraphId:'p-0',quote:'小贩'},appearance:[]});
  fixture.readingMode='continuous';
  fixture.storyState.bookPreparation.visualReviews['scene-2']=f.readingReviewFingerprint(fixture,'environment','scene-2');
  fixture.readingPlan={...fixture.readingPlan,status:'draft',startIdx:0,endIdx:2};
  const paused=f.setReadingPaused(f.approveReadingPlan(fixture,true),true);
  const target=path.join(dir,'paused.inkscene.json');
  fs.writeFileSync(target,JSON.stringify(paused));
  let texts=0,images=0,release;
  const gate=new Promise(done=>{release=done;});
  const server=http.createServer(async(req,res)=>{
    let raw='';for await(const chunk of req)raw+=chunk;
    const input=JSON.parse(raw);
    res.setHeader('Content-Type','application/json');
    if(!input.messages){images++;return res.end(JSON.stringify({data:[{b64_json:f.PNG_C.split(',')[1]}]}));}
    texts++;
    if(texts===1)await gate;
    const [system,user]=input.messages.map(m=>m.content);
    const result=system.includes('原文核对员')?{reviews:[{id:JSON.parse(user).entries[0].id,matchesSource:true}]}:
      system.includes('背景环境整理助手')?{environments:[{sceneId:'scene-3',environment:{
        description:'旧宅内木门敞开，石墙纹理清晰',layout:'木门位于石墙正中，地面向内延伸',
        camera:'平视中景广角',ambient:'安静清幽',objects:['木门'],timeOfDay:'不明',lighting:'柔和自然光',
        weather:'不明',materials:['木材','石材']}}]}:
      system.includes('剧情插画')?{visualPrompt:'木桌上的铜钥匙特写，柔和光线。'}:{portraitPrompt:'浅灰色素面上衣，自然短发，面部神情平静。'};
    res.end(JSON.stringify({choices:[{finish_reason:'stop',message:{content:JSON.stringify(result)}}]}));
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  let app,page;
  try{
    const env=launchEnv(root,dir);
    const baseUrl='http://127.0.0.1:'+server.address().port+'/v1';
    fs.mkdirSync(env.INKSCENE_TEST_USER_DATA,{recursive:true});
    fs.writeFileSync(path.join(env.INKSCENE_TEST_USER_DATA,'settings.json'),JSON.stringify({schemaVersion:1,
      readingEngine:'live',textProvider:{baseUrl,model:'fixture'},imageProvider:{enabled:true,baseUrl,model:'fixture-image'}}));
    const exe=process.argv[2];
    app=await _electron.launch({executablePath:exe?path.resolve(exe):require('electron'),args:exe?[]:[root],env,cwd:root});
    const choose=file=>app.evaluate(({dialog},file)=>{dialog.showOpenDialog=async()=>({canceled:false,filePaths:[file]});},file);
    page=await app.firstWindow();
    page.setDefaultTimeout(10000);
    const errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    page.on('console',msg=>{if(msg.type()==='error')console.log(msg.text().slice(0,200))});
    page.on('dialog',d=>d.accept().catch(()=>{}));
    const btn=name=>page.getByRole('button',{name,exact:true});
    await choose(filename);
    await btn('打开项目').click();
    const thumb=page.locator('.asset-gallery img').first();
    await expect(thumb).toHaveAttribute('src',/^blob:/,{timeout:12000});
    await expect.poll(()=>thumb.evaluate(img=>img.naturalWidth)).toBeGreaterThan(0);
    assert.ok(await page.locator('.asset-gallery article').count()<40);
    await page.locator('main.content').evaluate(node=>node.scrollTop=node.scrollHeight);
    await expect(btn('编辑角色125')).toBeVisible();
    await btn('编辑角色125').click();
    await expect(page.locator('dialog .art-media img').first()).toHaveAttribute('src',/^blob:/);
    await page.locator('dialog .art-media .art-preview').first().click();
    await expect(page.locator('.art-full')).toHaveAttribute('src',/^inkasset:/);
    await expect.poll(()=>page.locator('.art-full').evaluate(img=>img.naturalWidth)).toBeGreaterThan(0);
    await page.keyboard.press('Escape');await page.keyboard.press('Escape');
    await btn('合并重复角色').click();
    const checks=page.locator('dialog input[type=checkbox]');
    await checks.nth(0).check();await checks.nth(1).check();
    await btn('确认合并角色').click();
    await expect(page.locator('dialog')).toHaveCount(0);
    await btn('保存').click();
    await expect(page.locator('.dirty-dot')).toHaveCount(0);
    const saved=await f.readProjectBundle(filename);
    assert.equal(saved.characters.length,125);
    assert.equal(saved.characters.at(-1).basePortrait.dataUrl,data);
    assert.equal(JSON.stringify(saved).includes('inkasset:'),false);
    console.log('PASS thumbnail, virtual scroll, original, merge and portable save');
    await choose(target);await btn('打开').click();
    await expect(page.getByTestId('portrait-repairs')).toBeVisible();
    await btn('一键修复').click();
    const mentions=page.getByRole('checkbox',{name:/同时补齐仅被提及/});
    await expect(mentions).toBeChecked();
    await expect(page.locator('dialog')).toContainText('小贩');
    const gallery=page.getByRole('checkbox',{name:/同时补齐未用于阅读转场/});
    await expect(gallery).toBeChecked();
    await expect(page.locator('dialog')).toContainText('江南小巷、旧宅');
    await expect(page.locator('dialog')).toContainText('预计补齐 5 张');
    await expect(page.locator('dialog')).toContainText('其中 4 项');
    await gallery.uncheck();
    await expect(page.locator('dialog')).toContainText('预计补齐 3 张');
    await mentions.uncheck();
    await expect(page.locator('dialog')).toContainText('预计补齐 2 张');
    await mentions.check();
    await gallery.check();
    assert.equal(texts+images,0);
    await btn('开始全部修复').click();
    await expect.poll(()=>texts).toBe(1);
    await btn('保存').click();
    await expect.poll(()=>JSON.parse(fs.readFileSync(target)).characters[0].visualDesign.pendingPortraitReview).toBe(true);
    assert.equal(JSON.parse(fs.readFileSync(target)).readingPlan.paused,true);
    release();
    await expect(page.getByTestId('repair-result')).toContainText('已补齐 5 张',{timeout:18000});
    await expect(page.getByTestId('reading-task-status')).toContainText('已暂停');
    await btn('保存').click();
    await expect.poll(()=>JSON.parse(fs.readFileSync(target)).characters[0].basePortrait?.meta?.status).toBe('approved');
    assert.equal(JSON.parse(fs.readFileSync(target)).scenes[0].image.meta.status,'approved');
    await btn('一键修复').click();
    await expect(btn('开始全部修复')).toBeDisabled();
    const repaired=JSON.parse(fs.readFileSync(target));
    assert.equal(repaired.characters[1].basePortrait.meta.approvedByRepair,true);
    assert.equal(repaired.storyState.identities[1].presence,'mentioned');
    assert.equal(repaired.readingPlan.designVersions[mention],undefined);
    for(const s of repaired.scenes.slice(1)) {
      assert.equal(s.image.meta.status,'approved');
      assert.equal(s.image.meta.approvedByRepair,true);
      assert.equal(repaired.readingPlan.sceneVersions[s.id],undefined);
    }
    assert.equal(repaired.scenes[1].prompt,extra.prompt);
    assert.equal(texts,8);assert.equal(images,5);assert.deepEqual(errors,[]);
    console.log('PASS one-click scanning, repair, adoption, pause restore, no duplicates',dir);
  }catch(e){console.error(dir,texts,images,(await page?.locator('body').innerText().catch(()=>''))?.slice(-530));throw e;}
  finally{release();await app?.close().catch(()=>{});server.close();}
}
main().catch(e=>{console.error(e);process.exitCode=1});
