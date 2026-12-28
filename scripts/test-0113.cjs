// Offline Electron checks, isolated user data and test-only matting worker.
const { _electron, expect } = require('@playwright/test');
const fs=require('node:fs'),path=require('node:path'),http=require('node:http'),assert=require('node:assert/strict');
const {launchEnv}=require('./portrait-matting/qa-harness.cjs');
const root=path.resolve(__dirname,'..');
async function main(){
  fs.mkdirSync(path.join(root,'.task'),{recursive:true});
  const dir=fs.mkdtempSync(path.join(root,'.task/desktop-0113-'));
  const mod=path.join(dir,'fixtures.cjs');
  require('esbuild').buildSync({stdin:{contents:
    "export * from './src/shared/schema'; export * from './src/shared/reading-flow'; export * from './src/main/project-bundle';export * from './tests/helpers/visual-fixture';export * from './src/shared/portrait-cutout';",resolveDir:root},
    bundle:true,platform:'node',outfile:mod});
  const f=require(mod);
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
  // An expired plan, versioned empty design and a mentioned insert must be
  // repairable without silently consenting to a new reading plan.
  delete paused.readingPlan.deferredSceneIds;
  paused.characters[0].visualDesign.version=7;
  paused.scenes[0].narrativeFrame='mentioned';
  const target=path.join(dir,'paused.inkscene.json');
  fs.writeFileSync(target,JSON.stringify(paused));
  let texts=0,images=0,mode='outage';
  const events=[];
  let unblock;
  const gate=new Promise(resolve=>{unblock=resolve;});
  const server=http.createServer(async(req,res)=>{
    let raw='';for await(const chunk of req)raw+=chunk;
    const input=JSON.parse(raw);
    res.setHeader('Content-Type','application/json');
    if(!input.messages){images++;
      const label=input.prompt.includes('铜钥匙')?'CG':input.prompt.includes('旧宅')?'extraBG':input.prompt.includes('江南小巷')?'readyBG':'portrait';
      events.push('image:'+label);
      if(mode==='outage'){res.writeHead(503);return res.end(JSON.stringify({error:{message:'test unavailable'}}));}
      return res.end(JSON.stringify({data:[{b64_json:f.PNG_C.split(',')[1]}]}));}
    texts++;
    if(mode==='stopping')await gate;

    const [system,user]=input.messages.map(m=>m.content);
    events.push(system.includes('原文核对员')?'review:'+JSON.parse(user).entries[0].id:system.includes('背景环境整理助手')?'draft:BG':system.includes('剧情插画')?'draft:CG':'draft:role');
    const result=system.includes('原文核对员')?{reviews:[{id:JSON.parse(user).entries[0].id,matchesSource:mode!=='reject'}]}:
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
    const errors=[];
    const open=async ()=>{
      app=await _electron.launch({executablePath:path.resolve(exe),env,cwd:root});
      page=await app.firstWindow();
      page.setDefaultTimeout(12000);
      page.on('pageerror',e=>errors.push(e.message));
      page.on('dialog',d=>d.accept().catch(()=>{}));
      await app.evaluate(({dialog},file)=>{dialog.showOpenDialog=async()=>({canceled:false,filePaths:[file]});},target);
      await btn('打开项目').click();
      await expect(btn('一键修复')).toBeVisible();
    };
    const btn=name=>page.getByRole('button',{name,exact:true});
    async function attempt(){
      await open();
      await btn('一键修复').click();
      const preview=await page.locator('dialog').innerText();
      const startText=texts,startImages=images,idx=events.length;
      const resume=['reopened','recovered','resume'].includes(mode);
      if(resume)await page.getByRole('checkbox',{name:/仅续修/}).check();
      if(mode==='verify')await page.getByRole('checkbox',{name:/再次核对/}).check();
      await btn(resume?'继续修复':'开始全部修复').click();
      const done=page.getByTestId('repair-result');
      if(mode==='stopping'){
        await expect.poll(()=>texts-startText).toBe(1);
        await btn('停止修复').click();
        unblock();
      }
      await expect(done).toContainText(mode==='stopping'?'修复已停止':'修复结束',{timeout:45000});
      console.log(JSON.stringify({mode,preview:preview.match(/预计补齐 . 张画面/)?.[0],review:preview.match(/其中 . 项/)?.[0],done:await done.innerText(),texts:texts-startText,images:images-startImages,events:events.slice(idx)}));
      await btn('保存').click();
      await expect(page.locator('.save-toast').filter({hasText:'已保存'})).toBeVisible();
      const saved=JSON.parse(fs.readFileSync(target));
      assert.equal(saved.readingPlan.paused,true);
      assert.equal(saved.repairJob.state,mode==='stopping'?'stopped':['outage','reject'].includes(mode)?'partial':'complete');
      if(mode==='stopping'){
        assert.equal(images-startImages,0);
        assert.equal(saved.repairJob.remaining.length,5);
      }
      if(mode==='resume')assert.equal(texts-startText,6);
      if(mode==='outage'){
        assert.equal(saved.repairJob.failures.length,5);
        assert.equal(texts-startText,8);
        assert.equal(images-startImages,10);
        assert.ok(events.slice(idx,idx+8).every(e=>!e.startsWith('image:')));
      }
      if(mode==='reject')assert.equal(texts-startText,16);
      if(mode==='verify')assert.equal(texts-startText,9);
      const actual=[...saved.characters.map(c=>c.basePortrait),...saved.scenes.map(s=>s.image)].filter(a=>a?.meta?.status==='approved');
      console.log('approved',actual.length,'errors',errors.length);
      await app.close();app=null;
      return actual.length;
    }
    assert.equal(await attempt(),0);
    mode='reopened';
    const last=texts;
    assert.equal(await attempt(),5);
    assert.equal(texts,last);
    mode='reject';
    paused.id='proj-reject';
    fs.writeFileSync(target,JSON.stringify(paused));
    assert.equal(await attempt(),1);
    mode='recovered';
    assert.equal(await attempt(),5);
    mode='verify';
    paused.id='proj-verify';
    fs.writeFileSync(target,JSON.stringify(paused));
    assert.equal(await attempt(),5);
    mode='stopping';
    paused.id='proj-stop';
    fs.writeFileSync(target,JSON.stringify(paused));
    assert.equal(await attempt(),0);
    mode='resume';
    assert.equal(await attempt(),5);
    assert.deepEqual(errors,[]);
    console.log('PASS');
  }catch(e){console.error(dir,texts,images,(await page?.locator('body').innerText().catch(()=>''))?.slice(-530));throw e;}
  finally{unblock();await app?.close().catch(()=>{});server.close();}
}
main().catch(e=>{console.error(e);process.exitCode=1});
