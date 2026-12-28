// Offline Electron test. Only synthetic books and an isolated loopback text service.
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const assert = require('node:assert/strict');
const { _electron, expect } = require('@playwright/test');

async function main() {
  const root = path.resolve(__dirname, '..');
  fs.mkdirSync(path.join(root, '.task'), { recursive:true });
  const profile = fs.mkdtempSync(path.join(root, '.task/portrait-repair-'));
  const fixture = path.join(profile,'fixture.cjs');
  require('esbuild').buildSync({stdin:{contents:
    "export * from './src/shared/schema';export * from './src/shared/reading-flow';export * from './tests/helpers/visual-fixture';",
    resolveDir: root }, outfile:fixture, platform:'node', bundle:true});
  const f = require(fixture);
  const batch=!!process.env.INKSCENE_TEST_REPAIR_BATCH;
  const book = f.approvedStyle(f.baseProject('名单中有画龙和苏眉。\n画龙说：“来了。”苏眉说：“好。”后来换上红衣。'));
  const id = 'char-hualong';
  book.characters = [f.CharacterSchema.parse({ id, name:'画龙' })];
  book.storyState = { facts:[], conflicts:[], identities:[{ characterId:id, presence:'present',
    evidence:{paragraphId:'p-0',quote:'画龙'}, provisional:false, appearance:[] }],
    windows:[{ start:0, end:2, fingerprint:'legacy', reports:[{ stage:'design', targetId:id, status:'failed',
      failure:'format', reason:'立绘草稿未通过原文核对。没有制服依据。', attempts:2, requests:4, elapsedMs:0,
      estimated:false, cached:false, inputTokens:0, outputTokens:0 }] }],
    bookPreparation:{totalWindows:1,sourceFingerprint:f.bookSourceFingerprint(book),pending:[],visualReviews:{},
      sourceChecks:[{start:0,end:2,facts:true,coverage:true,identity:true,closeups:true}]} };
  if (batch) {
    book.characters.push(f.CharacterSchema.parse({id:'char-sumei',name:'苏眉'}));
    book.storyState.identities.push({...book.storyState.identities[0],characterId:'char-sumei',
      evidence:{paragraphId:'p-0',quote:'苏眉'}});
    const reports=book.storyState.windows[0].reports;
    reports.push({...reports[0],targetId:'char-sumei'});
  }
  book.readingMode='continuous';
  book.readingPlan={...book.readingPlan,status:'draft',startIdx:0,endIdx:2};
  const old=f.setReadingPaused(f.approveReadingPlan(book,true),!batch);
  const file=path.join(profile,'test.inkscene.json');
  fs.writeFileSync(file,JSON.stringify(old));
  const requests=[], errors=[], images=[];
  const revised='短发，浅灰素面上衣，双肩自然放松。';
  let release, acceptAll=false;
  const gate=new Promise(resolve=>release=resolve);
  const server=http.createServer(async(req,res)=>{
    let raw='';
    for await(const chunk of req) raw+=chunk;
    if (req.url==='/v1/images/generations') {
      images.push(JSON.parse(raw).prompt);
      res.setHeader('content-type','application/json');
      res.end(JSON.stringify({data:[{b64_json:f.PNG_C.split(',')[1]}]}));
      return;
    }
    const {messages}=JSON.parse(raw);
    requests.push(messages?.at(-1).content || '');
    if (batch && requests.length===1) await gate;
    const review=messages?.[0].content.includes('原文核对员');
    const target=review && JSON.parse(messages.at(-1).content).entries[0].id;
    const payload=batch ? (review
      ? {reviews:[{id:target,matchesSource:acceptAll || target===id,reason:'无制服依据'}]}
      : {portraitPrompt:revised})
      : review
      ? {reviews:[{id,matchesSource:requests.length===4,reason:'无制服依据'}]}
      : {portraitPrompt:requests.length===1?'身穿藏蓝制服，佩戴警徽。':revised};
    res.setHeader('content-type','application/json');
    res.end(JSON.stringify({choices:[{finish_reason:'stop',message:{content:JSON.stringify(payload)}}]}));
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const exe=process.argv[2];
  let app,page;
  try {
    const baseUrl='http://127.0.0.1:'+server.address().port+'/v1';
    fs.writeFileSync(path.join(profile,'settings.json'),JSON.stringify({schemaVersion:1,readingEngine:'live',
      textProvider:{model:'fixture',baseUrl,timeoutMs:15000},imageProvider:{enabled:batch,model:'fixture-image',baseUrl,timeoutMs:15000}}));
    app=await _electron.launch({executablePath:exe?path.resolve(exe):require('electron'),args:exe?[]:[root],
      cwd:root,env:{...process.env,...require('./portrait-matting/qa-harness.cjs').mattingEnv(root,profile),INKSCENE_TEST_USER_DATA:profile,APPDATA:profile,LOCALAPPDATA:profile}});
    page=await app.firstWindow();
    page.setDefaultTimeout(10000);
    page.on('pageerror',e=>errors.push(e.message));
    page.on('dialog',d=>d.accept().catch(()=>{}));
    await app.evaluate(({dialog},file)=>{dialog.showOpenDialog=async()=>({canceled:false,filePaths:[file]});},file);
    const button=name=>page.getByRole('button',{name,exact:true});
    const read=()=>JSON.parse(fs.readFileSync(file));
    await button('打开项目').click();
    if (batch) {
      const remaining=page.getByTestId('portrait-repairs');
      const status=page.getByTestId('reading-task-status');
      await expect(status).toContainText('正在自动修复立绘提示词');
      await expect.poll(()=>requests.length).toBe(1);
      await button('暂停自动生成').click();
      release();
      await expect(remaining).toContainText('1 个角色');
      await expect(status).toContainText('自动生成已暂停');
      assert.equal(requests.length,2);
      assert.equal(images.length,0);
      await button('继续自动生成').click();
      await expect(page.getByTestId('portrait-exhausted')).toContainText('1 项提示词');
      await expect(page.getByLabel('已有图片')).toHaveAttribute('value','1',{timeout:15000});
      // Duplicate second draft is not submitted for review again.
      assert.equal(requests.length,6);
      await button('保存').click();
      await expect.poll(()=>read().characters.map(c=>c.visualDesign.portraitRepair)).toEqual([undefined,'exhausted']);
      assert.deepEqual(Object.keys(read().readingPlan.designVersions),[id]);
      assert.equal(images.length,1);
      await page.reload();
      await button('打开项目').click();
      await expect(page.getByTestId('portrait-exhausted')).toBeVisible();
      await page.waitForTimeout(400);
      assert.equal(requests.length,6);
      acceptAll=true;
      await button('批量重试提示词 · 1').click();
      await expect(page.getByLabel('已有图片')).toHaveAttribute('value','2',{timeout:15000});
      assert.equal(requests.length,8);
      assert.doesNotMatch(requests.join(),/红衣/);
      assert.equal(images.length,2);
      assert.doesNotMatch(images.join(),/红衣|制服依据/);
      await button('保存').click();
      await expect.poll(()=>Object.keys(read().readingPlan.designVersions).length).toBe(2);
      assert.ok(read().characters.every(c=>c.visualDesign.status==='approved' && c.basePortrait?.meta?.approvalMode==='reading-plan'));
      assert.deepEqual(errors,[]);
      console.log('PASS auto repair, pause, resume, rejection limit, reopen, retry remaining, automatic image generation and adoption',profile);
      return;
    }
    await expect(page.getByTestId('portrait-repairs')).toContainText('1 个角色');
    await page.getByLabel('筛选素材').selectOption({label:'待确认'});
    await button('查看修复稿').click();
    const modal=page.getByRole('dialog');
    await expect(modal).toContainText('单人半身像');
    await expect(button('采用修复稿并加入作画')).toBeEnabled();
    assert.equal(requests.length,0);
    await page.waitForTimeout(400);
    await page.screenshot({path:path.join(profile,'repair.png')});
    if (process.env.INKSCENE_TEST_APPROVE_REPAIR) {
      await button('采用修复稿并加入作画').click();
      await page.keyboard.press('Escape');
      await button('保存').click();
      await expect.poll(()=>read().characters[0].visualDesign.status).toBe('approved');
      const saved=read();
      assert.match(saved.characters[0].visualDesign.portraitPrompt,/单人半身像/);
      assert.equal(saved.characters[0].visualDesign.pendingPortraitReview,undefined);
      assert.equal(saved.readingPlan.designVersions[id],saved.characters[0].visualDesign.version);
      assert.equal(saved.readingPlan.paused,true);
      assert.equal(requests.length,0);
      assert.deepEqual(errors,[]);
      console.log('PASS offline acceptance, no model calls, save, pause',profile);
      return;
    }
    await button('重新生成立绘提示词').click();
    await expect(modal).toContainText(revised,{timeout:12000});
    assert.equal(requests.length,4);
    assert.match(requests[2],/无制服依据/);
    assert.doesNotMatch(requests.join(),/红衣/);
    await button('确认此角色并加入作画').click();
    await page.keyboard.press('Escape');
    await button('保存').click();
    await expect.poll(()=>read().characters[0].visualDesign.status).toBe('approved');
    const saved=read();
    assert.equal(saved.characters[0].visualDesign.portraitPrompt,revised);
    assert.equal(saved.readingPlan.designVersions[id],saved.characters[0].visualDesign.version);
    assert.equal(saved.readingPlan.paused,true);
    assert.equal(requests.length,4);
    assert.deepEqual(errors,[]);
    console.log('PASS local recovery, pending filter, automatic correction, approval, save, pause',profile);
  } catch(e) {
    console.error(profile,requests.length,errors,(await page?.locator('body').innerText().catch(()=>''))?.slice(-750));
    throw e;
  } finally {
    release();
    await app?.close().catch(()=>{});
    server.close();
  }
}
main().catch(error=>{console.error(error);process.exitCode=1});
