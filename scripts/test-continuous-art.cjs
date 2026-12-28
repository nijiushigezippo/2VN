// Offline Electron test. Only synthetic books and an isolated loopback image service.
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const assert = require('node:assert/strict');
const { _electron, expect } = require('@playwright/test');

async function main() {
  const root = path.resolve(__dirname, '..');
  fs.mkdirSync(path.join(root, '.task'), { recursive:true });
  const profile = fs.mkdtempSync(path.join(root, '.task/continuous-art-'));
  const fixture = path.join(profile,'fixture.cjs');
  require('esbuild').buildSync({stdin:{contents:
    "export * from './src/shared/reading-flow';export * from './tests/helpers/visual-fixture';",
    resolveDir: root }, outfile:fixture, platform:'node', bundle:true});
  const f = require(fixture);
  const paragraphs = Array.from({length:100}, (_,i) => '第' + (i+1) + '段，江南小巷铺满青石板。');
  const book = f.approvedScene(f.approvedBaseProject(paragraphs.join('\n')));
  const base = book.scenes[0];
  book.scenes = [30,50,80].map((i,n) => ({...base, id:'scene-'+(n+1), paragraphStartIdx:i, paragraphEndIdx:i+1,
    type:n === 0 ? 'background' : 'illustration', closeup:n !== 0, locationAuthority:'manual',
    ...(n ? {prompt: n===1 ? '一把铜钥匙放在青石板上，雨后柔光。' : '石阶上放着一只旧木箱，灯笼微光。'} : {}),
    evidenceRefs:[{paragraphId:'p-'+i,quote:'江南小巷'}]}));
  book.readingMode = 'continuous';
  book.readingPlan = {...book.readingPlan, startIdx:0, endIdx:paragraphs.length, status:'draft', paused:false};
  const old = f.approveReadingPlan(book,true);
  assert.equal(f.getReadingAssetQueue(old).length,0);
  assert.equal(f.getReadingAssetQueue({...old,continuousArt:'all'}).length,3);
  const file = path.join(profile,'test.inkscene.json');
  fs.writeFileSync(file,JSON.stringify(old));
  const requests = [], errors = [];
  let release;
  const gate = new Promise(resolve=>release=resolve);
  const server = http.createServer(async(req,res)=>{
    let raw='';
    for await(const chunk of req) raw+=chunk;
    requests.push(JSON.parse(raw).prompt);
    if (requests.length===1) await gate;
    res.setHeader('content-type','application/json');
    res.end(JSON.stringify({data:[{b64_json:f.PNG_C.split(',')[1]}]}));
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const exe=process.argv[2];
  let app,page;
  try {
    const baseUrl='http://127.0.0.1:'+server.address().port+'/v1';
    fs.writeFileSync(path.join(profile,'settings.json'),JSON.stringify({schemaVersion:1,readingEngine:'classic',
      imageProvider:{enabled:true,model:'fixture-image',baseUrl,timeoutMs:15000}}));
    app=await _electron.launch({executablePath:exe?path.resolve(exe):require('electron'),args:exe?[]:[root],
      cwd:root,env:{...process.env,INKSCENE_TEST_USER_DATA:profile,APPDATA:profile,LOCALAPPDATA:profile}});
    page=await app.firstWindow();
    page.setDefaultTimeout(10000);
    page.on('pageerror',e=>errors.push(e.message));
    page.on('dialog',d=>d.accept().catch(()=>{}));
    await app.evaluate(({dialog},file)=>{dialog.showOpenDialog=async()=>({canceled:false,filePaths:[file]});},file);
    const button=name=>page.getByRole('button',{name,exact:true});
    const editor=()=>page.locator('nav').getByRole('button',{name:'作品编辑'}).click();
    const toggle=page.getByLabel('后台持续生成全书合格画面');
    const status=page.getByTestId('reading-task-status');
    await button('打开项目').click();
    await page.locator('.reader-page').waitFor();
    await editor();
    await expect(status).toContainText('等待翻页');
    await button('调整作画范围').click();
    await expect(toggle).not.toBeChecked();
    await toggle.check();
    await expect(page.getByRole('dialog')).toContainText('3 项待准备');
    await page.waitForTimeout(300);
    await page.screenshot({path:path.join(profile,'opt-in.png')});
    await page.getByRole('dialog').getByRole('button',{name:'取消'}).click();
    assert.equal(requests.length,0);
    await button('调整作画范围').click();
    await toggle.check();
    await button('开启全书作画').click();
    await expect.poll(()=>requests.length).toBe(1);
    await expect(status).toContainText('提前生成后文');
    await button('暂停自动生成').click();
    release();
    await expect(status).toHaveText('自动生成已暂停');
    await page.waitForTimeout(350);
    assert.equal(requests.length,1);
    await button('保存').click();
    await expect.poll(()=>JSON.parse(fs.readFileSync(file)).continuousArt).toBe('all');
    await page.reload();
    await button('打开项目').click();
    await page.locator('.reader-page').waitFor();
    await editor();
    await expect(status).toHaveText('自动生成已暂停');
    assert.equal(requests.length,1);
    await button('继续自动生成').click();
    await expect(status).toHaveText('全书合格画面已准备完成',{timeout:16000});
    assert.equal(requests.length,3);
    await button('后台任务').click();
    await expect(page.getByRole('dialog')).toContainText('全书合格画面已准备完成');
    await page.keyboard.press('Escape');
    await button('保存').click();
    await expect.poll(()=>JSON.parse(fs.readFileSync(file)).scenes.filter(s=>s.image?.meta?.status==='approved').length).toBe(3);
    assert.equal(JSON.parse(fs.readFileSync(file)).readingProgress.paragraphIdx,0);
    await button('调整作画范围').click();
    await toggle.uncheck();
    await button('改为随读作画').click();
    await expect(status).toContainText('等待翻页');
    assert.deepEqual(errors,[]);
    console.log('PASS old scope, opt-in, pause, reopen, resume, unattended completion, opt-out',requests.length,profile);
  } catch(e) {
    console.error(profile,requests.length,errors,(await page?.locator('body').innerText().catch(()=>''))?.slice(0,520));
    throw e;
  } finally {
    release();
    await app?.close().catch(()=>{});
    server.close();
  }
}
main().catch(error=>{console.error(error);process.exitCode=1});
