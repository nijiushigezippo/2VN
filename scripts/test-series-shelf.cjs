// Offline packaged-app regression. Only exercise disposable, local fixture books.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {_electron,expect}=require('@playwright/test');
const root=path.resolve(__dirname,'..'),tmp=path.join(root,'.task');
fs.mkdirSync(tmp,{recursive:true});
const dir=fs.mkdtempSync(path.join(tmp,'series-test-'));
const fixture=path.join(dir,'fixture.cjs');
require('esbuild').buildSync({stdin:{contents:[
  'export * from "./tests/helpers/visual-fixture";',
  'export {createProject} from "./src/shared/project-utils";',
  'export {readProjectBundle} from "./src/main/project-bundle";',
  'export {assetSourceFingerprint} from "./src/shared/portrait-cutout";'
].join('\n'),resolveDir:root},platform:'node',bundle:true,outfile:fixture});
const f=require(fixture);
const data=[
  ['山间-初雪','snow','第一章 初雪','暮色落在雪峰上。'],
  ['山间-雨夜','alley','第二章 归途','雨幕深处，巷口的灯又亮了。'],
  ['沙海古城','oasis','序章','风越过沙丘，城门缓缓开启。'],
  ['雪原电台','radio','起点','一阵电流声穿过山谷。'],
  ['白鹿之森','stag','序章','薄雾散去，一只白鹿从林中抬起头来。'],
  ['弦外之音','violin','夜曲','最后一位听众还坐在原来的位置。']
];
function sample(i){
  const [name,shot,chapter,text]=data[i];
  const book=f.approvedBaseProject([chapter,text,'林溪转过身来。','街上空无一人。','林溪合上伞。'].join('\n'));
  book.name=name;
  book.novel=f.createProject(book.novel.fullText,name).novel;
  book.readingMode='production';
  book.spoilerProtection=true;
  book.readingProgress={paragraphIdx:2,timestamp:new Date(2026,0,i+1).toISOString()};
  if(i===1){
    const c=book.characters[0],src=c.basePortrait;
    c.basePortrait=f.withTestCutout({...src,dataUrl:f.PNG_B,meta:{...src.meta,id:'different',identityFingerprint:f.assetSourceFingerprint(f.PNG_B)}});
  }
  const dataUrl='data:image/png;base64,'+fs.readFileSync(path.join(root,'docs/ui-concepts/dynamic',shot+'.png')).toString('base64');
  book.scenes=[{id:'scene-1',type:'background',paragraphStartIdx:0,paragraphEndIdx:2,promptStatus:'approved',promptVersion:1,prompt:'山水',location:'室外',
    image:{dataUrl,meta:{id:'first',kind:'scene',status:'approved',styleVersion:book.visualStyle.version,promptVersion:1}}}];
  return book;
}
async function checkRewrite(app,page,manager,click,snap){
  const prompt=manager.getByLabel('立绘提示词',{exact:true});
  const original=await prompt.inputValue();
  const modal=page.getByRole('dialog',{name:'重写立绘提示词',exact:true});
  const response='青年，深蓝色夹克，目光平静，正面半身像。';
  const manual=async(value,start,end=start)=>{
    await expect(prompt).toBeEditable();
    await expect(prompt).toBeFocused();
    await expect(prompt).toHaveValue(value);
    assert.deepEqual(await prompt.evaluate(t=>[document.hasFocus(),t.selectionStart,t.selectionEnd]),[true,start,end]);
    // Type without a second click, then click back in and insert Chinese text.
    await page.keyboard.type('k');
    const typed=value.slice(0,start)+'k'+value.slice(end);
    await expect(prompt).toHaveValue(typed);
    await prompt.click();
    await page.keyboard.press('Control+End');
    await page.keyboard.insertText('衣领');
    await expect(prompt).toHaveValue(typed+'衣领');
    await prompt.fill(value);
  };
  await app.evaluate(({ipcMain})=>{
    globalThis.rewriteTest={requests:0,images:0};
    ipcMain.removeHandler('proposeCharacterDesign');
    ipcMain.handle('proposeCharacterDesign',()=>{
      globalThis.rewriteTest.requests++;
      return new Promise(resolve=>{globalThis.rewriteTest.reply=resolve});
    });
    ipcMain.removeHandler('generateImage');
    ipcMain.handle('generateImage',()=>{globalThis.rewriteTest.images++;return {ok:false,error:'禁止生图'}});
  });
  const draft=original+'手动修改';
  await prompt.fill(draft);
  for(const choice of ['取消','关闭','Escape']){
    await prompt.evaluate(t=>t.setSelectionRange(1,3));
    await click('AI 重写',manager);
    await expect(modal).toContainText('可能产生文本费用');
    await expect(modal).toContainText('未保存');
    if(choice==='取消')await snap('rewrite');
    if(choice==='Escape')await page.keyboard.press('Escape');
    else await click(choice,modal);
    await manual(draft,1,3);
  }
  assert.equal(await app.evaluate(()=>globalThis.rewriteTest.requests),0);
  for(const outcome of ['failed','success','unchanged']){
    await prompt.evaluate(t=>t.setSelectionRange(1,3));
    await click('AI 重写',manager);
    await click('确认重写',modal);
    await expect(prompt).not.toBeEditable();
    await expect(manager.getByRole('button',{name:'AI 重写'})).toBeDisabled();
    await expect.poll(()=>app.evaluate(()=>!!globalThis.rewriteTest.reply)).toBe(true);
    await app.evaluate((_,result)=>{
      const pending=globalThis.rewriteTest;
      pending.reply(result);
      delete pending.reply;
    },outcome==='failed'?{ok:false,error:'模拟文本请求失败'}:{ok:true,data:{design:{portraitPrompt:response}}});
    if(outcome==='failed'){
      await expect(manager.getByRole('alert')).toContainText('模拟文本请求失败');
      await manual(draft,1,3);
    }else if(outcome==='success')await manual(response,response.length);
    else await manual(response,1,3);
  }
  await click('重新生成',manager);
  await click('取消',page.getByRole('dialog',{name:'生成角色立绘'}));
  await click('作品管理',manager);
  await click('取消',page.getByRole('dialog',{name:'放弃未应用的修改'}));
  await expect(prompt).toHaveValue(response);
  assert.deepEqual(await app.evaluate(()=>globalThis.rewriteTest),{requests:3,images:0});
  await prompt.fill(original);
  console.log('PASS rewrite focus, cancel/close/Escape, failure, changed and unchanged text, no image requests');
}
async function run(){
  const exe=process.argv[2];
  console.log(dir);
  const app=await _electron.launch({executablePath:exe?path.resolve(exe):require('electron'),args:exe?[]:[root],cwd:root,
    env:{...process.env,APPDATA:dir,LOCALAPPDATA:dir,INKSCENE_TEST_USER_DATA:dir}});
  const page=await app.firstWindow(),errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  page.on('dialog',d=>{errors.push('Unexpected native dialog: '+d.message());void d.dismiss()});
  page.setDefaultTimeout(6500);
  const click=(name,where=page)=>where.getByRole('button',{name,exact:true}).click();
  const snap=async name=>{await page.waitForTimeout(500);await page.screenshot({path:path.join(dir,name+'.png')})};
  const card=page.locator('.wide-card'), badge=page.locator('.collection-open');
  const title=page.locator('.cinema-copy h2');
  const manager=page.getByRole('dialog',{name:'系列管理'});
  const save=async()=>{await click('保存作品',manager);await expect(manager.getByRole('button',{name:'关闭'})).toBeEnabled();await click('关闭',manager)};
  const openManage=async (id,command)=>{
    await click('管理《'+data[id][0]+'》');
    const options=page.locator('.book-actions');
    await expect(options.locator('button')).toHaveText(command==='创建或加入系列'?
      ['创建或加入系列','删除作品']:['管理系列','系列角色库','删除作品']);
    await expect(options).not.toContainText(/\.(?:inkscene|2vn)\b/i);
    if(command==='系列角色库')await snap('book-actions');
    await click(command,page.locator('dialog[open]'));
    await expect(manager).toBeVisible();
  };
  const toggleGrouping=async()=>{
    await click('外观设置');
    await page.getByRole('switch',{name:'合并同系列作品'}).click();
    await click('关闭',page.locator('dialog[open]'));
  };
  const file=i=>path.join(dir,i+(i===0?'.inkscene':'.2VN'));
  try{
    await app.evaluate(({app,BrowserWindow},dir)=>{
      if(app.getPath('userData')!==dir)throw Error('Test profile not isolated');
      globalThis.fetch=()=>{throw Error('offline')};
      BrowserWindow.getAllWindows()[0].setSize(1280,800);
    },dir);
    for(let i=data.length-1;i>=0;i--){
      await app.evaluate(({dialog},name)=>{dialog.showSaveDialog=async()=>({canceled:false,filePath:name})},file(i));
      const result=await page.evaluate(p=>window.inkscene.saveProject(p,true),sample(i));
      assert.ok(result.ok,result.error);
    }
    await page.reload();
    await expect(card).toHaveCount(6);await expect(badge).toHaveCount(0);
    await expect(page.locator('.cinema-brand .vn-wordmark')).toHaveAccessibleName('2VN');
    await expect.poll(()=>page.locator('.cinema-brand img').evaluate(img=>img.naturalWidth)).toBeGreaterThan(0);
    await openManage(0,'创建或加入系列');
    await manager.getByLabel('系列名称').fill('山间');
    await click('创建系列',manager); await save();
    const original=fs.readFileSync(file(0));
    await expect(badge).toHaveCount(0);
    await openManage(1,'创建或加入系列');
    await click('加入已有系列',manager); await click('加入系列',manager);
    await click('保存作品',manager);
    const vols=manager.locator('.volume-list li');
    await expect(vols).toHaveCount(2);
    await snap('order');
    await vols.first().dragTo(vols.last());
    await expect(vols.first()).toContainText('雨夜');
    await click('保存顺序',manager);
    await expect(manager.getByRole('button',{name:'保存顺序'})).toBeDisabled();
    await expect.poll(async()=>await page.evaluate(async()=>(await window.inkscene.listRecentProjects()).data.find(b=>b.title==='山间-雨夜').seriesRank)).toBe(1);
    await click('上移山间-初雪',manager);await click('保存顺序',manager);
    await expect.poll(async()=>await page.evaluate(async()=>(await window.inkscene.listRecentProjects()).data.find(b=>b.title==='山间-雨夜').seriesRank)).toBe(2);
    await click('系列角色库',manager);
    await expect(manager.locator('.cast-person')).toHaveCount(0);
    await click('仅本次查看角色库',manager);
    await expect(manager.locator('.cast-person')).toHaveCount(2);
    await expect(manager.locator('.cast-exhibit img')).toHaveCount(1);
    const header=manager.locator('.series-head'),tools=manager.getByRole('group',{name:'立绘操作'});
    await expect(header.getByRole('button',{name:'批量同步'})).toBeVisible();
    await expect(tools.getByRole('button',{name:'上传图片'})).toBeVisible();
    await expect(manager.locator('.cast-more input')).toBeHidden();
    await manager.locator('.cast-more summary').click();
    await expect(manager.getByLabel('角色别名',{exact:true})).toBeEditable();
    await manager.locator('.cast-more summary').click();
    await click('历史版本',tools);
    await click('关闭',page.getByRole('dialog',{name:'历史版本'}));
    await expect(manager.getByLabel('立绘提示词',{exact:true})).toBeEditable();
    await snap('cast');
    await click('批量同步',manager);
    await expect(manager.getByRole('button',{name:'核对所选 0 组'})).toBeDisabled();
    await manager.locator('.cast-pair input').check();
    await click('核对所选 1 组',manager);await click('确认更新 1 组',manager);
    await expect(manager.getByRole('status')).toContainText('已保存 1 部作品',{timeout:18000});
    await expect(manager.locator('.cast-person')).toHaveCount(1);
    await expect(manager.locator('.cast-exhibit img')).toHaveCount(1);
    const after=fs.readFileSync(file(1));
    await checkRewrite(app,page,manager,click,snap);
    assert.deepEqual(fs.readFileSync(file(1)),after);
    const upload=path.join(dir,'upload.png');
    fs.writeFileSync(upload,Buffer.from(f.PNG_B.split(',')[1],'base64'));
    await app.evaluate(({dialog},file)=>{dialog.showOpenDialog=async()=>({canceled:false,filePaths:[file]})},upload);
    await click('上传图片',manager);
    await expect(manager.locator('.cast-exhibit img')).toHaveCount(2);
    await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].setSize(900,650));
    await snap('compact-cast');
    assert(await manager.evaluate(el=>el.scrollWidth<=el.clientWidth));
    for(const width of [900,800]){
      await app.evaluate(({BrowserWindow},w)=>BrowserWindow.getAllWindows()[0].setSize(w,w===900?650:600),width);
      await expect.poll(()=>manager.locator('.series-head,.cast-layout,.cast-image-tools,.cast-actions')
        .evaluateAll(nodes=>nodes.length===4 && nodes.every(el=>el.scrollWidth<=el.clientWidth))).toBe(true);
      await expect(tools.getByRole('button',{name:'历史版本'})).toBeInViewport();
      await expect(manager.getByRole('button',{name:'应用到系列 · 2'})).toBeInViewport();
    }
    await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].setSize(1280,800));
    await manager.locator('textarea').fill('一名青年，黑色短发，藏青色长风衣，棕色眼睛，正面半身像');
    await click('应用到系列 · 2',manager);
    await click('确认更新 2 部作品',manager);
    await expect(manager.getByRole('status')).toContainText('已保存 2 部作品',{timeout:18000});
    for (const n of [0,1])assert((await f.readProjectBundle(file(n))).characters[0].visualDesign.portraitPrompt.includes('藏青色'));
    await expect(manager.locator('.cast-exhibit img')).toHaveCount(1);
    for(const n of [0,1])assert.equal((await f.readProjectBundle(file(n))).characters[0].basePortrait.dataUrl,f.PNG_B);
    await click('恢复上次更新',manager);
    await click('确认恢复');
    await expect(manager.getByRole('status')).toContainText('已恢复 2 部作品');
    assert.deepEqual(fs.readFileSync(file(1)),after);
    // A source change clears the portrait until its IPC response arrives.
    // Check editability on the very first render, before that response.
    const prompt=manager.getByLabel('立绘提示词',{exact:true});
    const source=manager.getByLabel('造型来源');
    const targets=manager.locator('.cast-target input');
    await expect(targets).toHaveCount(2);
    await targets.first().uncheck();
    const early=await source.evaluate(select=>{
      select.selectedIndex=1;
      select.dispatchEvent(new Event('change',{bubbles:true}));
      const field=document.querySelector('.cast-options textarea');
      field.focus();
      return [document.activeElement===field,!field.readOnly,!field.disabled];
    });
    assert.deepEqual(early,[true,true,true]);
    const second=await source.inputValue();
    await page.keyboard.press('Control+End');
    const originalText=await prompt.inputValue();
    await page.keyboard.insertText('深蓝色衣领');
    await expect(manager.locator('.cast-exhibit img')).toHaveCount(1);
    await expect(prompt).toBeFocused();
    await expect(prompt).toHaveValue(originalText+'深蓝色衣领');
    await expect(manager.locator('.cast-prompt-bar')).toContainText('未保存');
    await page.keyboard.press('Shift+ArrowLeft');
    await click('放大编辑提示词',manager);
    const expanded=page.getByLabel('完整立绘提示词',{exact:true});
    await expect(expanded).toBeFocused();
    await page.keyboard.insertText('袖。');
    await click('完成编辑',page.getByRole('dialog',{name:'林溪 · 编辑立绘提示词'}));
    await expect(prompt).toBeFocused();
    const draftText=originalText+'深蓝色衣袖。';
    await expect(prompt).toHaveValue(draftText);
    await click('放大编辑提示词',manager);
    await expect(expanded).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(prompt).toBeFocused();
    await expect(prompt).toHaveValue(draftText);
    await page.keyboard.press('ArrowLeft');
    await click('仅存提示词草稿',manager);
    await click('保存草稿');
    await expect(manager.getByRole('status')).toContainText('已保存 1 部作品',{timeout:18000});
    await expect(prompt).toBeFocused();
    await expect(prompt).toHaveValue(draftText);
    assert.equal(await prompt.evaluate(t=>t.selectionStart),draftText.length-1);
    await expect(source).toHaveValue(second);
    await expect(targets.first()).not.toBeChecked();
    await expect(targets.last()).toBeChecked();
    await expect(manager.locator('.cast-prompt-bar')).toContainText('已存草稿');
    assert.equal((await f.readProjectBundle(file(1))).characters[0].artDraft,draftText);
    await click('恢复上次更新',manager);
    await click('确认恢复');
    await expect(manager.getByRole('status')).toContainText('已恢复 1 部作品');
    assert.deepEqual(fs.readFileSync(file(1)),after);
    console.log('PASS immediate editing, expanded selection, draft source, cursor, checked and unchecked targets');
    await click('关闭',manager);
    const saved=await f.readProjectBundle(file(1)),actor=saved.characters[0];
    assert.equal(saved.series.volume,2);
    assert.equal(actor.basePortrait.dataUrl,f.PNG_A);
    assert.ok(actor.assetArchive.some(row=>row.asset.dataUrl===f.PNG_B));
    assert.equal(actor.seriesIdentity,saved.series.cast[0].key);
    assert.equal(saved.readingProgress.paragraphIdx,2);
    assert.deepEqual(fs.readFileSync(file(0)),original);
    console.log('PASS join and compare, explicit batch adoption, original history, source intact');
    await page.reload();await expect(badge).toHaveCount(1);
    await expect(card).toHaveCount(5);await expect(title).toHaveText('雨夜');
    await page.mouse.move(10,310);await page.waitForTimeout(950);
    await snap('collection');
    const frame=page.locator('.shelf-exposure').last();
    const art=await frame.locator('img').getAttribute('src');
    await badge.click();await expect(card).toHaveCount(2);
    await page.mouse.move(10,310);
    await snap('expanded');
    await expect(title).toHaveText('雨夜');
    await expect(frame.locator('img')).toHaveAttribute('src',art);
    await expect(page.locator('.wide-name')).toHaveText(['初雪','雨夜']);
    await page.keyboard.press('ArrowLeft');await expect(title).toHaveText('初雪');
    await page.keyboard.press('Escape');await expect(title).toHaveText('雨夜');
    await expect(badge).toBeFocused();
    await click('进入故事《山间-雨夜》');
    await expect(page.locator('dialog.story-menu h1')).toHaveText('山间-雨夜');
    await page.keyboard.press('Escape');
    await click('收藏当前作品');await click('收藏');
    await expect(card).toHaveCount(1);await expect(title).toHaveText('山间-雨夜');
    await click('全部');await expect(badge).toHaveCount(1);
    await click('网格');await badge.click();await expect(card).toHaveCount(2);
    await click('章节目录《山间-初雪》');
    await expect(page.getByRole('dialog',{name:'章节目录'})).toContainText('初雪');
    await page.keyboard.press('Escape');
    await expect(page.locator('.collection-trail')).toBeVisible();
    await click('作品库',page.locator('.collection-trail'));
    await expect(card).toHaveCount(5);
    await click('沉浸');await toggleGrouping();await expect(card).toHaveCount(6);
    await page.reload();await expect(card).toHaveCount(6);await expect(badge).toHaveCount(0);
    await toggleGrouping();await expect(badge).toHaveCount(1);
    await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].setSize(900,650));
    await badge.click();await snap('compact');
    assert(await page.locator('main.content').evaluate(el=>el.scrollWidth<=el.clientWidth));
    await page.keyboard.press('Escape');
    console.log('PASS grouped cover, volume order, stable backdrop, story target, favorites, grid, persistence, compact layout');
    await click('删除作品');
    await expect(page.locator('.cinema-removal')).toContainText('山间-雨夜');
    await click('取消',page.locator('.cinema-removal'));
    await openManage(1,'系列角色库');
    await expect(manager.getByRole('button',{name:'仅本次查看角色库'})).toBeVisible();
    await click('关闭',manager);
    await openManage(1,'管理系列');
    await expect(manager.getByRole('button',{name:'添加续集'})).toBeEnabled();
    await click('移出系列',manager);await click('确认移出');await save();
    await expect(card).toHaveCount(6);await expect(badge).toHaveCount(0);
    const unlinked=await f.readProjectBundle(file(1));
    assert(!unlinked.series);assert(!unlinked.characters[0].seriesIdentity);
    assert.equal(unlinked.characters[0].basePortrait.dataUrl,f.PNG_A);
    assert.deepEqual(fs.readFileSync(file(0)),original);
    // A task snapshot is managed in the task drawer, never in the book menu.
    for(const i of [3,4]){
      const sampleBook=await f.readProjectBundle(file(i));
      const snapshot=await page.evaluate(p=>window.inkscene.checkpointWork(p),sampleBook);
      assert.ok(snapshot.ok,snapshot.error);
    }
    await page.reload();await expect(card).toHaveCount(6);
    await click('管理《白鹿之森》');
    await expect(page.locator('.book-actions button')).toHaveText(['创建或加入系列','删除作品']);
    await page.keyboard.press('Escape');
    await click('后台任务');
    const drawer=page.locator('.task-drawer');
    await drawer.locator('.task-recovery summary').click();
    await expect(drawer.getByRole('button',{name:'恢复处理任务《白鹿之森》'})).toBeVisible();
    await snap('recovery-points');
    await click('删除任务恢复点《白鹿之森》',drawer);
    await click('取消',page.getByRole('dialog',{name:'删除任务恢复点'}));
    await click('删除任务恢复点《白鹿之森》',drawer);
    await click('确认删除');
    await expect(drawer.getByRole('button',{name:'恢复处理任务《白鹿之森》'})).toHaveCount(0);
    assert(fs.existsSync(file(4)));
    await click('恢复处理任务《雪原电台》',drawer);
    await expect(drawer).toHaveCount(0);
    await expect(page.getByRole('heading',{name:'雪原电台',exact:true})).toBeVisible();
    console.log('PASS compact menu, direct cast, grid chapters, task snapshot safeguards');
    assert.deepEqual(errors,[]);
    console.log('PASS delete targets one volume and unlink keeps adopted portrait');
  }catch(e){
    console.error(errors,(await page.locator('body').innerText()).slice(-550));
    await snap('failure').catch(()=>{});throw e;
  }finally{await app.close()}
}
run().catch(e=>{console.error(e);process.exitCode=1});
