// Offline desktop smoke test with disposable credentials and a fake Electron fetch.
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { _electron, expect } = require('@playwright/test');
const root = path.resolve(__dirname,'..');
fs.mkdirSync(path.join(root,'.task'),{recursive:true});
const dir = fs.mkdtempSync(path.join(root,'.task/cloud-check-'));
const fixture = path.join(dir,'fixtures.cjs');
require('esbuild').buildSync({stdin:{contents:"export * from './tests/helpers/visual-fixture';",resolveDir:root},
  bundle:true, platform:'node',outfile:fixture});
const f = require(fixture);
const book = f.approvedScene(f.approvedBaseProject());
const env = {...process.env,INKSCENE_TEST_USER_DATA:dir,APPDATA:dir,LOCALAPPDATA:dir};
const executablePath = path.resolve(process.argv[2]);
const errors = [];

async function start() {
  const app = await _electron.launch({executablePath,env,cwd:root});
  await app.evaluate(({}, png)=>{
    globalThis.calls=[];
    globalThis.fetch=async (input,options)=>{
      globalThis.calls.push({url:String(input), key:options.headers?.Authorization, method:options.method});
      if(options.method==='HEAD') return new Response(null,{status:405});
      return Response.json({data:[{b64_json:png}]});
    };
  },f.PNG_A.split(',')[1]);
  return app;
}

async function run() {
  console.log(dir);
  let app=await start();
  try {
    const page=await app.firstWindow();
    page.setDefaultTimeout(8000);
    page.on('pageerror',e=>errors.push(e.message));
    const button=name=>page.getByRole('button',{name,exact:true});
    const platform=page.locator('#image-platform');
    const save=async name=>{
      await button('保存生图设置').click();
      await expect.poll(()=>page.evaluate(async()=>(await window.inkscene.getSettings()).data.settings.imageProvider.protocol)).toBe(name);
    };
    await button('设置').click();
    await platform.selectOption('dashscope');
    await page.locator('#image-enabled').check();
    await page.locator('#cloud-model').selectOption('wan2.6-t2i');
    await page.locator('#cloud-key').fill('fixture-ali-key');
    await save('dashscope');
    await expect(page.locator('#cloud-key')).toHaveValue('');
    await page.locator('#cloud-key').fill('unsaved');
    await platform.selectOption('ark');
    await expect(page.locator('#cloud-key')).toHaveValue('');
    await expect(page.locator('label[for=cloud-key]')).toContainText('未配置');
    await page.locator('#cloud-model').selectOption('doubao-seedream-5-5-261028');
    await page.locator('#cloud-key').fill('fixture-ark-key');
    await save('ark');
    await expect(page.locator('label[for=cloud-key]')).toContainText('已配置');
    await page.locator('#image-platform').evaluate(el=>el.scrollIntoView({block:'center'}));
    await expect(page.locator('#image-platform option:checked')).toHaveText('火山方舟');
    await expect(page.locator('#cloud-model option:checked')).toHaveText('豆包 Seedream 5.5');
    await page.screenshot({path:path.join(dir,'cloud.png')});
    const result=await page.evaluate(async book=>{
      const api=window.inkscene;
      const probe=await api.testConnection('ark');
      const gen=await api.generateImage(book,{type:'scene',id:'scene-1'},{fresh:true});
      const saved=(await api.getSettings()).data;
      const persist=await api.saveSettings({...saved.settings,saveApiKeys:true});
      return {probe,ok:gen.ok,error:gen.error,model:gen.data?.asset?.meta?.generationModel,saved,persist};
    },book);
    assert.ok(result.ok,result.error);
    assert.ok(result.probe.ok);
    assert.ok(result.persist.ok,result.persist.error);
    assert.equal(result.model,'doubao-seedream-5-5-261028');
    assert.ok(!JSON.stringify(result.saved).includes('fixture-'));
    const calls=await app.evaluate(()=>globalThis.calls);
    assert.deepEqual(calls.map(c=>[c.method,c.key]),[['HEAD',undefined],['POST','Bearer fixture-ark-key']]);
    for (const file of ['credentials.json','settings.json'])
      assert.ok(!fs.readFileSync(path.join(dir,file),'utf8').includes('fixture-'));
    await app.close();
    app=await start();
    const next=await app.firstWindow();
    await next.locator('.bookshelf-hero').waitFor();
    const statuses=await next.evaluate(async()=>{
      const api=window.inkscene;
      const settings=(await api.getSettings()).data.settings;
      const save=async (protocol,keys)=> (await api.saveSettings({...settings,
        imageProvider:{...settings.imageProvider,protocol,cloudModel:undefined}},keys)).data.keyStatus.image;
      return [await save('ark'),await save('qianfan'),await save('dashscope'),await save('ark',{clearImage:true}),
        await save('dashscope'),await save('openai-images'),await save('comfyui')];
    });
    assert.deepEqual(statuses,[true,false,true,false,true,false,false]);
    assert.deepEqual(errors,[]);
    console.log('PASS settings, anonymous probe, scene IPC, key isolation, encrypted restart and selective clearing');
  } finally {await app.close();}
}
run().catch(e=>{console.error(e);process.exitCode=1;});
