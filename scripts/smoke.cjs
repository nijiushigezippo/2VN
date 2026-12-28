const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const assert = require('node:assert/strict');
const { _electron } = require('@playwright/test');
const { launchEnv } = require('./portrait-matting/qa-harness.cjs');

const root = path.resolve(__dirname, '..');
const output = path.join(root, '.task', 'smoke');
fs.mkdirSync(output, { recursive:true });
const requests = [];
const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aXl8AAAAASUVORK5CYII=';
const quietEntrance = '季禾走进竹影书房';
const lateEntrance = '陈蓉来到石墙储藏室';
let malformedOpeningFacts = false;
let firstFactsGate;
let secondFactsGate;
let lateCoverageGate;
let lateCoverageAttempts = 0;
const server = http.createServer(async (request, response) => {
  let body = '';
  for await (const chunk of request) body += chunk;
  const json = JSON.parse(body || '{}');
  const userText=(json.messages||[]).filter(item=>item.role==='user').map(item=>item.content).join('\n');
  const system=json.system??json.messages?.find(item=>item.role==='system')?.content??'';
  let payload={ok:true};
  if(system.startsWith('只提取')) payload={facts:[],locations:[]};
  if(system.startsWith('只补提')) payload={locations:[]};
  if(system.startsWith('逐段核对')) {
    const source=JSON.parse(userText).source;
    const late=source.find(part=>part.text.includes(lateEntrance));
    payload={checkedParagraphIds:source.map(part=>part.id),
      identities:late?[{name:'陈蓉',presence:'present',evidence:{paragraphId:late.id,quote:lateEntrance}}]:[],
      locations:late?[{name:'石墙储藏室',frame:'current',entry:{paragraphId:late.id,quote:lateEntrance}}]:[]};
    if (late && lateCoverageGate && ++lateCoverageAttempts <= 2) payload.checkedParagraphIds.pop();
  }
  if(system.includes('原文核对员')) {
    payload={reviews:JSON.parse(userText).entries.map(({id})=>({id,matchesSource:true}))};
  }
  if(system.startsWith('只识别')) payload={identities:[]};
  if(userText.includes(quietEntrance)) {
    const evidence={paragraphId:'p-0',quote:quietEntrance};
    if(system.startsWith('只提取') && malformedOpeningFacts) {
      payload={facts:'incomplete'};
      malformedOpeningFacts=false;
    }
    if(system.startsWith('只补提')) payload={locations:[{name:'竹影书房',frame:'current',entry:evidence}]};
    if(system.startsWith('只识别')) payload={identities:[{name:'季禾',evidence,presence:'present'}]};
  }
  if(system.includes('全书风格审阅助手')) payload={genre:'安静的写实叙事',era:'现代日常',region:'江南城镇',rendering:'细腻写实绘画',
    palette:'青灰和浅褐',lighting:'柔和漫射光',texture:'细致的石面与木纹',negativePrompt:'文字和水印',evidenceParagraphIds:['p-0']};
  if(system.includes('角色视觉设计助手')) payload={portraitPrompt:'圆润脸型和细长眼睛，乌黑及肩直发，穿深灰薄针织衫和浅色内搭。'};
  if(system.includes('背景环境整理助手')) {
    const scenes=[...userText.matchAll(/"sceneId"\s*:\s*"([^"]+)"[\s\S]*?"location"\s*:\s*"([^"]+)"/g)];
    payload={environments:scenes.map(([,sceneId, location])=>({sceneId,environment:{description:`${location}内的深色木架、木桌和窗`,
      layout:'窗居画面左侧，后方木架沿墙排开',camera:'平视广角，前景开阔',ambient:'安静清幽',
      lighting:'窗边柔和光线',timeOfDay:'不明',weather:'不明',objects:['木架','木桌','窗户'],materials:['木材']}}))};
  }
  if(system.startsWith('只规划')) payload={shotProposals:[]};
  if(system.startsWith('只把原文转换成可演出的剧本行')) {
    const {context}=JSON.parse(userText);
    payload={dialogueLines:context.catalog.paragraphs.map(({paragraphId,fragments})=>({
      paragraphId,anchors:fragments.flatMap(fragment=>fragment.anchors)
    }))};
  }
  const reply=JSON.stringify(payload);
  requests.push({path:request.url, headers:request.headers, body:json});
  if (firstFactsGate && system.startsWith('只提取')) {
    const waiting = firstFactsGate;
    firstFactsGate = undefined;
    await waiting;
  }
  if (secondFactsGate && system.startsWith('只提取') && JSON.parse(userText).source[0]?.id === 'p-12') {
    const waiting = secondFactsGate;
    secondFactsGate = undefined;
    await waiting;
  }
  if (lateCoverageGate && system.startsWith('逐段核对') && lateCoverageAttempts === 3 && userText.includes(lateEntrance)) {
    const waiting = lateCoverageGate;
    lateCoverageGate = undefined;
    await waiting;
  }
  response.setHeader('Content-Type', 'application/json');
  if (request.url === '/v1/images/generations') response.end(JSON.stringify({data:[{b64_json:png}]}));
  else if (request.url === '/v1/messages') response.end(JSON.stringify({id:'fixture',type:'message',role:'assistant',content:[{type:'text',text:reply}],stop_reason:'end_turn'}));
  else if (request.url === '/v1/chat/completions') response.end(JSON.stringify({choices:[{message:{role:'assistant',content:reply},finish_reason:'stop'}]}));
  else { response.statusCode=404; response.end(JSON.stringify({error:{message:'Unknown fixture route'}})); }
});

async function main() {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}/v1`;
  const packaged = process.argv[2] ? path.resolve(root, process.argv[2]) : null;
  const electron = await _electron.launch({
    executablePath:packaged || require('electron'),
    args:packaged ? [] : [root],
    cwd:root,
    env:launchEnv(root, output, {ELECTRON_DISABLE_SECURITY_WARNINGS:'true'}),
    timeout:45000
  });
  const errors=[];
  let closing=false;
  try {
    const page=await electron.firstWindow();
    page.on('dialog',dialog=>void dialog.accept().catch(error=>{if(!closing)errors.push(error.message);}));
    electron.process().stderr.on('data',chunk=>fs.appendFileSync(path.join(output,'electron-stderr.txt'),chunk));
    page.on('console',message=>{if(message.type()==='error')fs.appendFileSync(path.join(output,'console-errors.txt'),message.text()+'\n');});
    page.on('pageerror',error=>errors.push(error.message));
    await page.waitForLoadState('domcontentloaded');
    await page.screenshot({path:path.join(output,'00-loaded.png')});
    fs.writeFileSync(path.join(output,'loaded-url.txt'),page.url(),'utf8');
    await page.waitForFunction(()=>!!window.inkscene, undefined, {timeout:10000});
    await page.screenshot({path:path.join(output,'01-workbench.png')});
    const initialBody=await page.locator('body').innerText();
    fs.writeFileSync(path.join(output,'initial-body.txt'),initialBody,'utf8');
    assert.equal(await page.title(),'2VN');
    const settingsResult=await page.evaluate(()=>window.inkscene.getSettings());
    assert.equal(settingsResult.ok,true,settingsResult.error);
    const initial={...settingsResult.data.settings,readingEngine:'classic'};
    const checks=[];
    for (const protocol of ['openai-chat','anthropic-messages']) {
      const settings={...initial,saveApiKeys:false,textProvider:{...initial.textProvider,protocol,baseUrl,model:'fixture-text',timeoutMs:5000,jsonMode:'none'},imageProvider:{...initial.imageProvider,enabled:true,baseUrl,model:'fixture-image',timeoutMs:5000}};
      const save=await page.evaluate(({settings})=>window.inkscene.saveSettings(settings,{text:'fixture-text-key',image:'fixture-image-key'}),{settings});
      assert.equal(save.ok,true,save.error);
      const tested=await page.evaluate(()=>window.inkscene.testConnection());
      assert.equal(tested.ok,true,tested.error);
      const sent=requests.at(-1);
      assert.equal(sent.path,protocol==='openai-chat'?'/v1/chat/completions':'/v1/messages');
      if(protocol==='openai-chat') assert.equal(sent.headers.authorization,'Bearer fixture-text-key');
      else {assert.equal(sent.headers['x-api-key'],'fixture-text-key');assert.ok(sent.headers['anthropic-version']);assert.equal(sent.body.response_format,undefined);}
      checks.push(protocol+' IPC connection test passed');
    }
    require('esbuild').buildSync({entryPoints:[path.join(root,'src/shared/demo-project.ts')],outfile:path.join(output,'fixture.cjs'),bundle:true,platform:'node',format:'cjs'});
    const fixture=require(path.join(output,'fixture.cjs')).createDemoProject();
    const prepared=await page.evaluate(async project=>{
      const stages=new Set();
      const stop=window.inkscene.onReadingPreparationProgress(event=>stages.add(event.stage));
      try {
        const result=await window.inkscene.prepareReading(project,0,2);
        return {result,stages:[...stages]};
      } finally {stop();}
    },fixture);
    assert.equal(prepared.result.ok,true,prepared.result.error);
    assert.ok(prepared.result.data.project.storyState.windows.some(window=>window.start===0&&window.end===2));
    for (const stage of ['facts','identity','dialogue','director']) assert.ok(prepared.stages.includes(stage),stage);
    assert.equal(prepared.result.data.project.novel.fullText,fixture.novel.fullText);
    assert.equal(await page.evaluate(()=>typeof window.inkscene.analyze),'undefined');
    const retried=await page.evaluate(project=>window.inkscene.retryDialogue(project,'p-1'),fixture);
    assert.equal(retried.ok,true,retried.error);
    assert.equal(retried.data.paragraphId,'p-1');
    checks.push('layered preparation reports stage progress and retries one dialogue through desktop IPC');
    const count=requests.length;
    // 演示项目自带已审核风格/设计；先显式改回未审核，验证后端门禁在任何 HTTP 之前生效。
    fixture.visualStyle={...fixture.visualStyle,status:'unreviewed'};
    fixture.characters[0].visualDesign={...fixture.characters[0].visualDesign,status:'unreviewed'};
    const denied=await page.evaluate(project=>window.inkscene.generateImage(project,{type:'character',id:project.characters[0].id}),fixture);
    assert.equal(denied.ok,false);assert.equal(requests.length,count);
    // 新视觉流水线门禁：基准图生成需要已审核的当前全书风格与角色详细设计。
    fixture.visualStyle={...fixture.visualStyle,genre:'古风',era:'架空古代',region:'江南水乡',rendering:'水彩与细腻数字绘画结合',palette:'青灰与浅蓝',lighting:'柔和自然光',texture:'纸面水彩质感',negativePrompt:'文字、水印',notes:'保持统一柔和色调',status:'approved',version:1,evidenceParagraphIds:['p-0'],sourceDescription:'测试样本'};
    fixture.characters[0].visualDesign={...fixture.characters[0].visualDesign,age:'约十八岁',face:'清秀柔和的脸型，杏眼',hair:'乌黑长发，简单发髻',body:'纤瘦中等身高',clothing:'浅蓝色古代衣裙',accessories:'半旧油纸伞',identityFeatures:'浅蓝衣裙与温婉气质',avoid:'不要添加原文未提及的伤疤',designNotes:'便于后续表情与姿态编辑',status:'approved',version:1};
    fixture.characters[0].promptStatus='approved';
    const generated=await page.evaluate(project=>window.inkscene.generateImage(project,{type:'character',id:project.characters[0].id}),fixture);
    assert.equal(generated.ok,true,generated.error);assert.match(generated.data.dataUrl,/^data:image\/png;base64,/);
    const diagnostics=await page.evaluate(projectId=>window.inkscene.getImageDiagnostics(projectId),fixture.id);
    assert.equal(diagnostics.ok,true,diagnostics.error);
    assert.equal(diagnostics.data[0].details.promptType,'character');
    assert.equal(diagnostics.data[0].details.positive,requests.at(-1).body.prompt);
    assert.doesNotMatch(JSON.stringify(diagnostics.data),/fixture-image-key|便于后续表情与姿态编辑|data:image/);
    checks.push('actual image prompt diagnostic readable and contains no keys, notes or media');
    // Automatic local matting must return a transparent derivative while the canonical original stays untouched.
    assert.equal(generated.data.asset.dataUrl,generated.data.dataUrl);
    assert.ok(generated.data.asset.cutout,generated.error);
    assert.match(generated.data.asset.cutout.dataUrl,/^data:image\/png;base64,/);
    checks.push('unapproved image request blocked before HTTP; approved image request completed');
    const imageFile=path.join(output,'fixture.png');fs.writeFileSync(imageFile,Buffer.from(png,'base64'));
    const stamp=Date.now();const projectFile=path.join(output,`roundtrip-${stamp}.inkscene.json`);const uiFile=path.join(output,`ui-${stamp}.inkscene.json`);
    await electron.evaluate(({dialog},paths)=>{
      dialog.showSaveDialog=async()=>({canceled:false,filePath:paths.project});
      dialog.showOpenDialog=async(options)=>({canceled:false,filePaths:[options.title?.includes('图片')?paths.image:paths.project]});
    },{project:projectFile,image:imageFile});
    const picked=await page.evaluate(()=>window.inkscene.pickImage());assert.equal(picked.ok,true,picked.error);assert.equal(picked.data.dataUrl,generated.data.dataUrl);
    fixture.characters[0].basePortrait=generated.data.asset;
    fixture.characters[0].expressionPortraits.happy={dataUrl:generated.data.dataUrl};
    fixture.readingProgress.paragraphIdx=3;
    const saved=await page.evaluate(project=>window.inkscene.saveProject({...project,apiKey:'must-not-export'},true),fixture);
    assert.equal(saved.ok,true,saved.error);assert.ok(fs.existsSync(projectFile));
    const persisted=JSON.parse(fs.readFileSync(projectFile,'utf8'));
    assert.equal(persisted.novel.fullText,fixture.novel.fullText);assert.equal(persisted.readingProgress.paragraphIdx,3);assert.equal(persisted.apiKey,undefined);
    assert.equal(persisted.characters[0].expressionPortraits.happy.dataUrl,generated.data.dataUrl);
    await page.reload();
    await page.waitForFunction(() => !!window.inkscene);
    assert.equal(persisted.characters[0].basePortrait.dataUrl,generated.data.dataUrl);
    assert.equal(persisted.characters[0].basePortrait.cutout.dataUrl,generated.data.asset.cutout.dataUrl);
    const opened=await page.evaluate(()=>window.inkscene.openProject());assert.equal(opened.ok,true,opened.error);assert.equal(opened.data.project.id,fixture.id);
    checks.push('native image import and project round-trip preserved source, images and progress without secrets');
    // 最近项目也可能名为“雨巷初遇（演示项目）”，这里必须创建新演示项目。
    await page.getByRole('button',{name:'体验演示项目',exact:true}).click();
    await page.getByRole('button',{name:'保存',exact:true}).waitFor();
    await page.screenshot({path:path.join(output,'02-demo.png')});
    const demoBody=await page.locator('body').innerText();
    fs.writeFileSync(path.join(output,'demo-body.txt'),demoBody,'utf8');
    checks.push('demo button opened');
    await electron.evaluate(({dialog},destination)=>{dialog.showSaveDialog=async()=>({canceled:false,filePath:destination});},uiFile);
    await page.getByRole('button',{name:'保存',exact:true}).click();
    for(let i=0;i<60&&!fs.existsSync(uiFile);i++)await page.waitForTimeout(50);
    assert.ok(fs.existsSync(uiFile),'new UI project must use a new save dialog, not an older project path');
    assert.equal(JSON.parse(fs.readFileSync(projectFile,'utf8')).id,fixture.id);
    checks.push('new project save did not overwrite an older open project');
    assert.equal(await page.locator('.advanced-toggle').count(),0);
    const nav = name => page.locator('nav').getByRole('button',{name,exact:true}).click();
    const visitAsset = async kind => {
      await nav('作品编辑');
      await page.getByRole('button',{name:kind==='characters'?/^角色立绘 ·/:/^场景背景 ·/}).click();
      await page.locator('.asset-gallery button').first().click();
      await page.getByRole('button',{name:'更多操作',exact:true}).click();
      await page.locator(kind==='characters'?'.chars-page':'.scenes-page').waitFor();
    };
    for(const name of ['characters','scenes']){
      await visitAsset(name);
      await page.screenshot({path:path.join(output,name+'.png')});
      checks.push(name+' opened from the asset gallery');
    }
    await page.getByRole('button',{name:'审阅全书风格'}).click();
    await page.locator('.style-review[open]').waitFor();
    checks.push('asset editor reaches inline style review without a mode switch');
    const controls=await page.getByRole('button').allTextContents();
    fs.writeFileSync(path.join(output,'buttons.json'),JSON.stringify(controls,null,2),'utf8');
    for(const [name,pattern] of [['reader',/沉浸式阅读/],['settings',/设置$/]]) {
      const button=page.getByRole('button',{name:pattern}).first();
      if(await button.count()) {await button.click();await page.waitForTimeout(150);if(name==='reader'){for(let i=0;i<3;i++)await page.getByRole('button',{name:/下一段/}).click();}await page.screenshot({path:path.join(output,name+'.png')});checks.push(name+' page opened');}
    }
    await page.getByRole('button',{name:'保存',exact:true}).click();await page.waitForTimeout(150);
    assert.equal(JSON.parse(fs.readFileSync(uiFile,'utf8')).readingProgress.paragraphIdx,3);
    await electron.evaluate(({dialog},destination)=>{dialog.showOpenDialog=async()=>({canceled:false,filePaths:[destination]});},uiFile);
    await page.getByRole('button',{name:'打开',exact:true}).click();await page.waitForTimeout(150);
    await page.getByRole('button',{name:/沉浸式阅读/}).click();
    assert.match(await page.locator('.para-source').innerText(),/4\s*\/\s*32/);
    await page.screenshot({path:path.join(output,'reader-restored.png')});
    checks.push('reader progress restored after UI save and UI reopen');
    await visitAsset('scenes');
    const backgroundEditor = page.locator('.prompt-textarea');
    await backgroundEditor.fill('雪后的女生宿舍楼，砖墙下有一位女人。');
    await page.locator('#scene-prompt-problem').waitFor();
    assert.match(await page.locator('#scene-prompt-problem').innerText(), /女人/);
    assert.equal(await page.getByRole('button',{name:'批准',exact:true}).isDisabled(),true);
    await page.getByRole('button',{name:'从环境数据重建',exact:true}).click();
    await page.locator('#scene-prompt-problem').waitFor({state:'detached'});
    await page.getByRole('button',{name:'批准',exact:true}).click();
    checks.push('background draft shows the preflight error and rebuilds from existing scene environment');
    if (!(await page.locator('.scene-frame img').count())) {
      await electron.evaluate(({dialog},destination)=>{dialog.showOpenDialog=async()=>({canceled:false,filePaths:[destination]});},imageFile);
      await page.getByRole('button',{name:'导入图片',exact:true}).click();
      await page.locator('.scene-frame img').waitFor({timeout:8000});
    }
    await page.getByText('标记图片异常',{exact:true}).click();
    await page.getByRole('button',{name:'标记并归档',exact:true}).click();
    await page.getByText(/已标记异常并保留原图/).waitFor();
    assert.equal(await page.locator('.scene-frame img').count(),0);
    await page.getByText('添加剧情 CG',{exact:true}).click();
    await page.getByRole('button',{name:'为该段添加 CG',exact:true}).click();
    await page.locator('.prompt-textarea').fill('一位旅人在雨中经过木桥，浅灰天空，平视中景。');
    await page.getByRole('button',{name:'批准',exact:true}).click();
    const promptPreview = await page.locator('.prompt-preview').last().textContent();
    assert.match(promptPreview,/姓名栏|对话框/); // these belong to the second (negative) preview only
    assert.match(await page.locator('.prompt-preview').nth(-2).textContent(),/剧情事件CG/);
    await page.getByRole('button',{name:'保存',exact:true}).click();
    await page.waitForTimeout(150);
    const report=JSON.parse(fs.readFileSync(uiFile,'utf8'));
    assert.ok(Object.values(report.sceneAssetIssues).some(issue=>issue.type==='ui_contamination'));
    assert.ok(report.scenes.some(scene=>scene.type==='illustration'&&scene.promptStatus==='approved'));
    checks.push('scene UI archives a marked background and creates an independently approved CG');
    await page.getByRole('button',{name:/设置$/}).click();
    assert.equal(await page.locator('#analysis-mode').count(),0);
    checks.push('settings no longer expose an analysis mode selector');
    await page.locator('.settings-page select').filter({has:page.locator('option[value="openai-chat"]')}).selectOption('openai-chat');
    await page.locator('.settings-page input[type=url]').first().fill(baseUrl);
    await page.locator('.settings-page input[type=text]').first().fill('ui-fixture-model');
    await page.locator('.settings-page input[type=password]').first().fill('ui-fixture-key');
    const beforeTest=requests.length;
    await page.getByRole('button',{name:'保存并测试连接',exact:true}).click();
    for(let i=0;i<100&&requests.length===beforeTest;i++)await page.waitForTimeout(50);
    assert.equal(requests.at(-1).path,'/v1/chat/completions');assert.equal(requests.at(-1).body.model,'ui-fixture-model');assert.equal(requests.at(-1).headers.authorization,'Bearer ui-fixture-key');
    checks.push('settings connection button tested the current edited form and new key');
    await nav('作品编辑');
    await page.getByRole('button',{name:'作品设置',exact:true}).click();
    await page.locator('.project-tools > summary').click();
    await page.getByText('指定范围分析',{exact:true}).click();
    await page.getByLabel('起始段落',{exact:true}).fill('1');
    const beforeAdvanced=requests.length;
    await page.getByRole('button',{name:'开始分析',exact:true}).click();
    await page.waitForFunction(() => !document.querySelector('.reading-prep-progress') &&
      Array.from(document.querySelectorAll('.editor-progress')).some(el => el.innerText.includes('待确认')), null, {timeout:15000});
    assert.ok(requests.slice(beforeAdvanced).some(request=>request.body.messages?.[0]?.content.startsWith('只提取')));
    const advancedFile=path.join(output,`advanced-${stamp}.inkscene.json`);
    await electron.evaluate(({dialog},destination)=>{dialog.showSaveDialog=async()=>({canceled:false,filePath:destination});},advancedFile);
    await page.getByRole('button',{name:'另存为',exact:true}).click();
    for(let i=0;i<60&&!fs.existsSync(advancedFile);i++)await page.waitForTimeout(50);
    const advancedProject=JSON.parse(fs.readFileSync(advancedFile,'utf8'));
    assert.ok(advancedProject.storyState.windows.length);
    assert.equal(advancedProject.readingPlan.status,'draft');
    checks.push('advanced range analysis uses the same layered pipeline');

    await page.getByRole('button',{name:'新建',exact:true}).click();
    const chapter = [`雨点沿灰砖滑落。${quietEntrance}。`,
      ...Array.from({length:24},(_,i)=>`第${i+1}段的雨声。`), `${lateEntrance}。`].join('\n\n');
    await page.getByPlaceholder('在此粘贴小说正文...').fill(chapter);
    let releaseFacts;
    firstFactsGate = new Promise(resolve => { releaseFacts = resolve; });
    let releaseSecondFacts;
    secondFactsGate = new Promise(resolve => { releaseSecondFacts = resolve; });
    malformedOpeningFacts = true;
    try {
      await page.getByRole('button',{name:'下一步 · 选择模式',exact:true}).click();
      await page.getByRole('button',{name:'确认并开始',exact:true}).click();
      const progress = page.locator('.reading-prep-progress');
      await progress.getByText(/全书风格已校验.*正在等待模型响应/).waitFor({timeout:10000});
      assert.equal(await progress.locator('.reading-prep-stage').textContent(), '提取原文事实');
      assert.equal(await progress.locator('.reading-progress-bar span').evaluate(element=>element.style.width), '0%');
      await nav('作品编辑');
      await nav('设置');
      await nav('作品编辑');
      await progress.waitFor({timeout:3000});
      checks.push('switching pages during a blocked preparation request preserves the active job');
    } finally { releaseFacts(); }
    try {
      await page.getByText(/第 2\/3 个窗口。 正在等待模型响应/).waitFor({timeout:15000});
      await page.getByRole('button',{name:'取消准备',exact:true}).click();
      await page.getByText(/已停止准备并保留完成的窗口/).waitFor({timeout:15000});
      await page.getByText(/原文已核对 1\/3 个窗口/).waitFor();
    } finally { releaseSecondFacts(); }
    const beforeResume = requests.length;
    let releaseLateCoverage;
    lateCoverageGate = new Promise(resolve => { releaseLateCoverage = resolve; });
    try {
      await page.getByRole('button',{name:'补齐导入全文',exact:true}).click();
      const progress = page.locator('.reading-prep-progress');
      await progress.getByText('正在自动重试第 25–26 段（1/2）',{exact:true}).waitFor({timeout:15000});
      await progress.getByText(/正在等待模型响应/).waitFor({timeout:15000});
      assert.match(await progress.innerText(), /未通过原因.*核对未覆盖/);
      assert.equal(await page.getByRole('button',{name:'确认并开始阅读',exact:true}).isDisabled(),true);
    } finally { releaseLateCoverage(); }
    await page.getByText(/原文已核对 3\/3 个窗口/).waitFor({timeout:15000});
    const view = async (group,name) => {
      await page.locator('.editor-tabs').getByRole('button',{name:group}).click();
      await page.locator('.asset-gallery article').filter({hasText:name}).first().locator('.art-preview').click();
    };
    const closeEditor = () => page.getByRole('button',{name:'关闭',exact:true}).click();
    await view(/^角色立绘/,'季禾');
    const role=page.locator('.reading-character-card').filter({hasText:'季禾'});
    const portrait=role.locator('details').filter({hasText:'基准立绘提示词'});
    await portrait.getByText('基准立绘提示词',{exact:true}).click({timeout:10000});
    assert.match(await portrait.innerText(),/正向提示词[\s\S]*圆润脸型和细长眼睛/);
    assert.equal(await role.getByText('立绘描述',{exact:true}).first().isVisible(),true);
    assert.equal(await role.getByText('年龄感',{exact:true}).count(),0);
    await closeEditor();
    await view(/^场景背景/,'竹影书房');
    const setting=page.locator('.reading-scene-card').filter({hasText:'竹影书房'});
    assert.match(await setting.first().innerText(),/背景提示词\s+场景背景：环境：竹影书房/);
    await closeEditor();
    await view(/^角色立绘/,'陈蓉');
    await page.locator('.reading-character-card').filter({hasText:'陈蓉'})
      .getByText('基准立绘提示词',{exact:true}).waitFor();
    await closeEditor();
    await view(/^场景背景/,'石墙储藏室');
    assert.match(await page.locator('.reading-scene-card').filter({hasText:'石墙储藏室'}).first().innerText(),
      /背景提示词\s+场景背景：环境：石墙储藏室/);
    await closeEditor();
    const promptFile=path.join(output,`prompts-${stamp}.inkscene.json`);
    await electron.evaluate(({dialog},destination)=>{dialog.showSaveDialog=async()=>({canceled:false,filePath:destination});},promptFile);
    await page.getByRole('button',{name:'保存',exact:true}).click();
    for(let i=0;i<60&&!fs.existsSync(promptFile);i++)await page.waitForTimeout(50);
    assert.ok(fs.existsSync(promptFile));
    const promptProject=JSON.parse(fs.readFileSync(promptFile,'utf8'));
    assert.equal(promptProject.worldBible.scannedParagraphs,26);
    const reports=promptProject.storyState.windows[0].reports;
    assert.equal(reports.find(report=>report.stage==='facts').status,'completed');
    assert.equal(reports.find(report=>report.stage==='coverage').status,'completed');
    assert.equal(promptProject.novel.fullText,chapter);
    assert.equal(promptProject.readingPlan.endIdx,26);
    assert.equal(Object.keys(promptProject.readingPlan.designVersions).length,2);
    assert.ok(promptProject.characters.every(character=>character.visualDesign.portraitPrompt && !character.visualDesign.age));
    assert.deepEqual(promptProject.storyState.bookPreparation.pending,[]);
    const resumedSources=requests.slice(beforeResume).filter(request=>request.body.messages?.[0]?.content.startsWith('只提取'));
    assert.ok(resumedSources.length>0);
    assert.ok(resumedSources.every(request=>JSON.parse(request.body.messages.at(-1).content).source[0]?.id!=='p-0'));
    checks.push('default import covers multiple bounded windows and includes character designs near the end');
    checks.push('cancelling full preparation preserves the first window and resuming skips it');
    checks.push('failed full-book coverage automatically retries with persistent UI status and unlocks approval on success');
    checks.push('style completion leaves facts waiting visible until the server returns');
    checks.push('desktop whole-book entry reviews all windows and saves its coverage report');
    const duplicateFile=path.join(output,`duplicate-role-${stamp}.inkscene.json`);
    const seasonRole=promptProject.characters.find(character=>character.name==='季禾');
    const duplicate={...seasonRole,id:'char-layered-duplicated-role',visualDesign:{...seasonRole.visualDesign,
      portraitPrompt:'乌黑短发，穿深灰色针织衫。'},baseAppearanceBefore:26};
    const identity=promptProject.storyState.identities.find(record=>record.characterId===seasonRole.id);
    fs.writeFileSync(duplicateFile,JSON.stringify({...promptProject,name:'重复角色回归',
      characters:[...promptProject.characters,duplicate],
      storyState:{...promptProject.storyState,identities:[...promptProject.storyState.identities,{...identity,characterId:duplicate.id}]}
    }));
    const beforeRepair=requests.length;
    await electron.evaluate(({dialog},destination)=>{dialog.showOpenDialog=async()=>({canceled:false,filePaths:[destination]});},duplicateFile);
    await page.getByRole('button',{name:'打开',exact:true}).click();
    await page.locator('.editor-header h1').filter({hasText:'重复角色回归'}).waitFor();
    await page.getByRole('button',{name:/^角色立绘 ·/}).click();
    await page.waitForFunction(()=>document.querySelectorAll('.asset-gallery article').length===2);
    assert.equal(await page.locator('.asset-gallery article').filter({hasText:'季禾'}).count(),1);
    assert.ok(await page.getByRole('button',{name:'确认并开始阅读',exact:true}).isEnabled());
    assert.equal(requests.length,beforeRepair);
    checks.push('opening a project with two named designs shows a single character card and requires no model request');
    await view(/^角色立绘/,'季禾');
    await role.getByText('微调角色设计（可选，修改后需要重新确认）',{exact:true}).click();
    const portraitEditor=role.getByRole('textbox');
    await portraitEditor.fill('乌黑及肩直发，穿深蓝针织衫，神情平静。');
    await portraitEditor.press('Tab');
    await role.locator('.reading-field-value').filter({hasText:/^乌黑及肩直发，穿深蓝针织衫，神情平静。$/}).waitFor();
    await closeEditor();
    assert.ok(await page.getByRole('button',{name:'确认并开始阅读',exact:true}).isEnabled());
    assert.equal(requests.length,beforeRepair);
    checks.push('editing the one-paragraph portrait locally remains eligible for reader confirmation');
    await page.getByRole('button',{name:'确认并开始阅读',exact:true}).click();
    await page.locator('.reader-page').waitFor({timeout:10000});
    assert.match(await page.locator('.reader-page').innerText(), /雨点沿灰砖滑落/);
    checks.push('approved layered preparation enters the reader with the original text');
    const encrypted=await page.evaluate(settings=>window.inkscene.saveSettings({...settings,saveApiKeys:true},{text:'fixture-encrypted-secret',image:'fixture-encrypted-image'}),initial);
    assert.equal(encrypted.ok,true,encrypted.error);
    const stored=fs.readFileSync(path.join(output,'profile','credentials.json'),'utf8');
    assert.equal(stored.includes('fixture-encrypted-secret'),false);assert.equal(stored.includes('fixture-encrypted-image'),false);
    checks.push('Windows safeStorage persisted only encrypted credential data');
    assert.equal(errors.length,0,errors.join('\n'));
    await page.evaluate(settings=>window.inkscene.saveSettings({...settings,saveApiKeys:false},{clearText:true,clearImage:true}),initial);
    fs.writeFileSync(path.join(output,'report.json'),JSON.stringify({ok:true,packaged:!!packaged,checks,rendererErrors:errors,requestCount:requests.length},null,2),'utf8');
    process.stdout.write(JSON.stringify({ok:true,checks,requestCount:requests.length})+'\n');
  } finally { closing=true; await electron.close(); }
}
main().catch(error=>{process.stderr.write(error.stack+'\n');process.exitCode=1;}).finally(()=>server.close());
