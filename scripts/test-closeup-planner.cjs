// Offline package check with an isolated profile, fake text and single-pixel image providers.
const {_electron,expect}=require('@playwright/test');
const fs=require('node:fs'),path=require('node:path'),http=require('node:http'),assert=require('node:assert/strict');
const root=path.resolve(__dirname,'..');
async function main(){
  fs.mkdirSync(path.join(root,'.task'),{recursive:true});
  const dir=fs.mkdtempSync(path.join(root,'.task/test-closeups-'));
  const mod=path.join(dir,'fixtures.cjs');
  require('esbuild').buildSync({stdin:{contents:"export * from './tests/helpers/visual-fixture';",resolveDir:root},
    bundle:true,platform:'node',outfile:mod});
  const f=require(mod);
  const quote='她打开了信封，发现一把铜钥匙。';
  const book=f.approvedStyle(f.baseProject('她在房间里静静地坐着。\n'+quote+'\n门外有人说话。'));
  book.readingMode='continuous';
  book.readingPlan.paused=true;
  book.readingProgress.paragraphIdx=1;
  const promptsOnly=process.argv.includes('--prompts');
  const repair=process.argv.includes('--repair');
  if(repair) Object.assign(book.readingPlan,{status:'approved',startIdx:0,endIdx:3,
    styleVersion:book.visualStyle.version,approvedAt:new Date().toISOString()});
  const target=path.join(dir,'test.inkscene.json');
  fs.writeFileSync(target,JSON.stringify(book));
  const counts={plan:0,draft:0,check:0,image:0};
  const server=http.createServer(async(req,res)=>{
    let raw='';for await(const chunk of req)raw+=chunk;
    res.setHeader('Content-Type','application/json');
    const data=JSON.parse(raw);
    if(!data.messages){counts.image++;return res.end(JSON.stringify({data:[{b64_json:f.PNG_C.split(',')[1]}]}));}
    const [system,user]=data.messages.map(m=>m.content);
    let result;
    if(system.includes('原文核对员')){
      counts.check++;
      result={reviews:JSON.parse(user).entries.map(e=>({id:e.id,matchesSource:counts.check>1,reason:'移除额外物件'}))};
    }else if(system.startsWith('只规划')){
      counts.plan++;
      const ref={paragraphId:'p-1',quote};
      result={shotProposals:[],closeups:[{start:ref,end:ref,focus:'铜钥匙',visualPrompt:'打开信封，露出一把铜钥匙。'}]};
    }else{
      counts.draft++;
      result={visualPrompt:'俯视近景，打开的信封中露出一把铜钥匙，浅景深聚焦钥匙轮廓。',camera:{focusX:.72,focusY:.55,text:'left'}};
    }
    res.end(JSON.stringify({choices:[{finish_reason:'stop',message:{content:JSON.stringify(result)}}]}));
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const baseUrl='http://127.0.0.1:'+server.address().port+'/v1';
  const env={...process.env,INKSCENE_TEST_USER_DATA:dir,APPDATA:dir,LOCALAPPDATA:dir};
  fs.writeFileSync(path.join(dir,'settings.json'),JSON.stringify({schemaVersion:1,
    textProvider:{baseUrl,model:'mock'},imageProvider:{enabled:true,baseUrl,model:'test-image'}}));
  let app;
  try{
    app=await _electron.launch({executablePath:path.resolve(process.argv[2]),env,cwd:root});
    const page=await app.firstWindow();
    page.setDefaultTimeout(12000);
    const errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    page.on('dialog',d=>d.accept().catch(()=>{}));
    await app.evaluate(({dialog},file)=>{dialog.showOpenDialog=async()=>({canceled:false,filePaths:[file]});},target);
    const btn=name=>page.getByRole('button',{name,exact:typeof name==='string'});
    try{
      await btn('打开项目').click();
      if(repair) {
        await btn('一键修复').click();
        await expect(page.locator('dialog')).toContainText('补选 1 张特写');
        await btn('开始智能修复').click();
        await btn('关闭').click();
      } else {
      await btn(/重点特写与插画/).click();
      await btn('重新规划特写').click();
      await expect(page.locator('dialog')).toContainText('已选新增 1 张');
      assert.equal(counts.plan,0);
      await btn('用 AI 补选全文镜头').click();
      await expect(page.locator('dialog')).toContainText('已分析 1 批');
      assert.equal(counts.image,0);
      if(promptsOnly)await page.getByRole('checkbox',{name:/自动生成图片/}).uncheck();
      await btn(promptsOnly?'仅补提示词':'确认补齐特写').click();
      }
      await expect(page.getByTestId('repair-result')).toContainText(promptsOnly?'已核对 1/1':'已补齐 1 张',{timeout:25000});
      if (!promptsOnly && !repair) {
        await btn('编辑').first().click();
        await page.locator('.cine-editor summary').click();
        await page.getByAltText('原图焦点').click();
        await page.getByRole('slider',{name:/倍率/}).press('ArrowRight');
        await page.locator('.cine-editor select').last().selectOption('left');
        await btn('应用取景').click();
        await expect(page.locator('.cine-editor')).toContainText('已应用取景');
        await page.locator('dialog').getByRole('button',{name:'关闭',exact:true}).click();
      }
      await btn('保存').click();
      await expect(page.locator('.save-toast').filter({hasText:'已保存'})).toBeVisible();
      const saved=JSON.parse(fs.readFileSync(target));
      assert.equal(saved.scenes.length,1);
      assert.equal(saved.scenes[0].closeupBeat.reviewed,true);
      assert.equal(saved.scenes[0].compositionHint.focusX,.72);
      if(promptsOnly){
        assert.equal(saved.scenes[0].image,null);
        assert.ok(saved.readingPlan.paused);
      }else assert.equal(saved.scenes[0].image.meta.status,'approved');
      if (!promptsOnly && !repair) {
        assert.equal(saved.scenes[0].image.camera.text,'left');
        assert.equal(saved.scenes[0].image.camera.zoom,1.1);
      }
      assert.equal(saved.readingProgress.paragraphIdx,1);
      assert.deepEqual(counts,{plan:repair?0:1,draft:2,check:2,image:promptsOnly?0:1});
      assert.deepEqual(errors,[]);
      console.log('PASS replan, review, rewrite, second review, image and save',counts);
    }catch(e){console.error((await page.locator('body').innerText()).slice(-780),counts,errors);throw e;}
  }finally{await app?.close();server.close();}
}
main().catch(e=>{console.error(e);process.exitCode=1});
