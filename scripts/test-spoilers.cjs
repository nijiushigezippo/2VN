// Isolated Electron smoke test with existing, tiny local PNG fixtures. No providers or keys.
const fs=require('node:fs'), path=require('node:path'), assert=require('node:assert/strict');
const {_electron,expect}=require('@playwright/test');
const root=path.resolve(__dirname,'..'), base=path.join(root,'.task');
fs.mkdirSync(base,{recursive:true});
const dir=fs.mkdtempSync(path.join(base,'spoiler-'));
const fixture=path.join(dir,'fixture.cjs');
require('esbuild').buildSync({entryPoints:['tests/helpers/visual-fixture.ts'],platform:'node',bundle:true,outfile:fixture});
const {approvedScene,approvedBaseProject,PNG_B}=require(fixture);
const book=approvedScene(approvedBaseProject('林溪走过石桥。\n巷子里传来一声叹息。\n信封中藏着钥匙。\n尾声。'));
book.readingMode='continuous';
const bg=book.scenes[0];
bg.image={dataUrl:PNG_B,meta:{id:'frame-1',kind:'scene',status:'approved',styleVersion:book.visualStyle.version,promptVersion:1}};
book.scenes.push({...bg,id:'scene-2',type:'illustration',closeup:true,location:'暗室',closeupFocus:'秘密钥匙',
  summary:'密信的真相',prompt:'钥匙和信件',paragraphStartIdx:2,paragraphEndIdx:3,image:null,presentCharacters:[],
  evidenceRefs:[{paragraphId:'p-2',quote:'钥匙'}]});
// Use the real editor with an in-memory replacement for ArtActions.generate.
// The fake only returns the PNG already in this fixture, with no IPC or network.
async function proposalTest(page) {
  const bundled=await require('esbuild').build({plugins:[{name:'reject-previews',setup(build){
    build.onLoad({filter:/thumbnails\.ts$/},()=>({contents:'export function requestPreview(){ throw Error("Unexpected preview"); }'}));
  }}],stdin:{resolveDir:root,loader:'tsx',contents:`
    import React from 'react';
    import {createRoot} from 'react-dom/client';
    import {ArtCard} from './src/renderer/components/ArtCard';
    const root=createRoot(document.body.appendChild(document.createElement('div')));
    window.showTestEditor=(book,portrait,number,quick)=>{
      const row=portrait?book.characters[0]:book.scenes[number];
      const target=portrait?{type:'character',kind:'base',id:row.id}:{type:'scene',id:row.id};
      window.calls=[];
      const actions={
        cgEnabled:true, updateShot:()=>{throw Error('Unexpected masked edit');},
        queued:new Set(), eligible:new Set(), failures:new Map(), busy:false,
        editor:{quick,protected:true,concealImage:true,close:()=>root.render(null)},
        generate:async(target,prompt)=>{
          window.calls.push(['request',target.id,prompt]);
          const asset=book.scenes[0].image;
          return {original:row,prompt,result:{asset,dataUrl:asset.dataUrl}};
        },
        adopt:(target,proposal)=>{window.calls.push(['adopt',target.id,proposal.prompt]);row.artDraft=proposal.prompt;return true;}
      };
      root.render(<ArtCard project={book} key={target.id} target={target} actions={actions}/>);
    };`},platform:'browser',bundle:true,minify:true,outfile:'test.js',write:false,format:'iife',
    define:{'process.env.NODE_ENV':'"production"'}});
  await page.evaluate(bundled.outputFiles.find(file=>file.path.endsWith('.js')).text);
  const dialog=page.locator('dialog[open]').last();
  for (const [portrait,index,quick] of [[true,0,false],[false,0,false],[false,1,false],[false,0,true]]) {
    await page.evaluate(params=>window.showTestEditor(...params),[book,portrait,index,quick]);
    const id=portrait?book.characters[0].id:book.scenes[index].id;
    const prompt=quick?book.scenes[index].prompt:'测试保存的提示词 '+id;
    if(!quick) {
      const area=dialog.locator('textarea');
      await area.fill(prompt);
      assert.deepEqual(await page.evaluate(()=>window.calls),[]);
      await dialog.getByRole('button',{name:/^(重新)?生成图片$/}).click();
    }
    await expect(dialog).toContainText('新图已生成');
    await expect(page.locator('dialog[open] img')).toHaveCount(0);
    await dialog.getByRole('button',{name:'采用新图',exact:true}).click();
    await expect(page.locator('dialog[open]')).toHaveCount(1);
    assert.deepEqual(await page.evaluate(()=>window.calls),[['request',id,prompt],['adopt',id,prompt]]);
    await dialog.getByRole('button',{name:'关闭',exact:true}).click();
    await expect(page.locator('dialog[open]')).toHaveCount(0);
  }
  console.log('PASS offline stub: edited prompt, masked result and adoption for all categories, one request per action');
}
async function run(){
  const exe=process.argv[2];
  const app=await _electron.launch({executablePath:exe?path.resolve(exe):require('electron'),args:exe?[]:[root],cwd:root,
    env:{...process.env,INKSCENE_TEST_USER_DATA:dir,APPDATA:dir,LOCALAPPDATA:dir}});
  let page;
  const errors=[];
  console.log(dir);
  try {
    page=await app.firstWindow();
    page.setDefaultTimeout(9000);
    page.on('pageerror',e=>errors.push(e.message));
    await page.waitForSelector('.bookshelf-page');
    await app.evaluate(({dialog},folder)=>{
      dialog.showSaveDialog=async()=>({canceled:false,filePath:folder+'/smoke.inkscene'});
    },dir);
    const result=await page.evaluate(book=>window.inkscene.saveProject(book,true),book);
    assert.ok(result.ok,result.error);
    await page.reload();
    const editBook=page.locator('.edit-book').first();
    await expect(editBook).toBeAttached();
    await expect(page.locator('.wide-card img')).toHaveCount(0);
    await editBook.evaluate(el=>el.click());
    const gallery=page.locator('.editor-gallery');
    await expect(gallery).toBeVisible();
    const checkbox=gallery.getByRole('checkbox',{name:/防剧透/});
    await expect(checkbox).toBeChecked();
    const dialog=page.locator('dialog[open]').last();
    const button=(el,name)=>el.getByRole('button',{name,exact:true});
    const close=()=>button(dialog,'关闭').click();
    const cards=gallery.locator('.asset-gallery article');
    const search=gallery.getByRole('searchbox');
    for(const [tab,secret] of [['角色立绘','林溪'],['场景背景','江南小巷'],['重点特写与插画','秘密钥匙']]){
      await gallery.locator('.editor-tabs button').filter({hasText:tab}).click();
      await expect(cards).toHaveCount(1);
      await expect(cards).toHaveAttribute('data-visibility','locked');
      await expect(gallery.locator('img')).toHaveCount(0);
      assert.doesNotMatch(await gallery.innerHTML(),/林溪|溪儿|江南小巷|密信的真相|暗室|秘密钥匙|data:image/);
      await search.fill(secret);
      await expect(cards).toHaveCount(0);
      await search.fill('');
      await button(cards,'编辑').click();
      await button(dialog,'只编辑提示词').click();
      await expect(dialog.locator('img')).toHaveCount(0);
      const draft=dialog.locator('textarea').first();
      const text=(await draft.inputValue())+'，冷蓝色调';
      await draft.fill(text);
      await button(dialog,'保存修改').click();
      await expect(button(dialog,'保存修改')).toBeDisabled();
      await expect(dialog.getByRole('button',{name:/^(重新)?生成图片$/})).toBeEnabled();
      await close();
      await expect(gallery.locator('img')).toHaveCount(0);
      await button(cards,'编辑').click();
      await button(dialog,'只编辑提示词').click();
      await expect(draft).toHaveValue(text);
      await expect(dialog.locator('img')).toHaveCount(0);
      await close();
      await button(cards,'编辑').click();
      await button(dialog,'仅查看此项').click();
      if(tab!=='重点特写与插画') await expect(dialog.locator('.art-media img')).toHaveCount(1);
      await close();
      await expect(gallery.locator('img')).toHaveCount(0);
      await expect(cards).toHaveAttribute('data-visibility','locked');
      console.log('PASS',tab,'masked metadata, search, draft, generation control and local reveal');
    }
    await checkbox.click();
    await button(dialog,'保留防剧透').click();
    await expect(checkbox).toBeChecked();
    await checkbox.click();
    await button(dialog,'显示全部素材').click();
    await expect(cards).toContainText('秘密钥匙');
    await button(cards,'编辑').click();
    await dialog.locator('.cg-ref-title').click();
    await expect(dialog).toContainText('未开启');
    await dialog.getByLabel('添加出镜角色').selectOption('char-a');
    await dialog.getByLabel('林溪动作').fill('推着轮椅');
    await dialog.getByLabel('林溪位置').fill('左后方');
    await dialog.getByLabel('参考背景').selectOption('off');
    await close();
    await button(cards,'编辑').click();
    await dialog.locator('.cg-ref-title').click();
    await expect(dialog.getByLabel('林溪动作')).toHaveValue('推着轮椅');
    await expect(dialog.getByLabel('林溪位置')).toHaveValue('左后方');
    await expect(dialog.getByLabel('参考背景')).toHaveValue('off');
    await dialog.getByLabel('参考背景').scrollIntoViewIfNeeded();
    await page.screenshot({path:path.join(dir,'cg.png')});
    await button(dialog,'不参考人物').click();
    await expect(dialog.getByLabel('林溪动作')).toHaveCount(0);
    await close();
    console.log('PASS CG reference editor, cast and background choices, no provider used');
    await checkbox.click();
    await expect(cards).not.toContainText('秘密钥匙');
    await button(page,'一键修复').click();
    await expect(dialog).toContainText('阅读画面完整度');
    assert.doesNotMatch(await dialog.innerHTML(),/林溪|江南小巷|密信的真相|暗室|秘密钥匙/);
    await close();
    await page.screenshot({path:path.join(dir,'gallery.png')});
    await proposalTest(page);
    assert.deepEqual(errors,[]);
    console.log('PASS settings, masked repair, no provider used');
  }catch(e){
    if(page){console.log(errors,(await page.locator('body').innerText()).slice(-780));await page.screenshot({path:path.join(dir,'error.png')});}
    throw e;
  }finally{
    await app.evaluate(({dialog})=>{dialog.showMessageBox=async()=>({response:1});});
    await app.close();
  }
}
run().catch(e=>{console.error(e);process.exitCode=1});
