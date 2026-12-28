// Real bookshelf -> desktop host -> native engine, with no connections or user data.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {_electron,expect}=require('@playwright/test');
const checkVisibleFrame = require('./check-embedded-frame.cjs');
const root=path.resolve(__dirname,'..'),base=path.join(root,'.task');
fs.mkdirSync(base,{recursive:true});
const dir=fs.mkdtempSync(path.join(base,'cinema-')), fixture=path.join(dir,'book.cjs');
require('esbuild').buildSync({entryPoints:['src/shared/project-utils.ts'],platform:'node',bundle:true,outfile:fixture});
const apiBook=require(fixture);
const turns=process.argv.includes('--turns');
if(turns) assert.equal(process.platform,'win32','Native page turn checks require Windows');
const clickTitlebar = require('./click-test-titlebar.cjs').bind(null,dir);

async function checkPageTurns(app,page) {
  const runtime=path.join(dir,'runtime-reader');
  const last=JSON.parse(fs.readFileSync(path.join(runtime,'last-reader.json'),'utf8'));
  const file=path.join(runtime,last.projectKey,last.scriptVersion+'-'+last.source,'inkscene-reader-heartbeat.json');
  const beat=()=>JSON.parse(fs.readFileSync(file,'utf8'));
  const {pid,ordinal}=beat();
  const handle=await app.evaluate(({BrowserWindow})=>{
    const win=BrowserWindow.getAllWindows()[0];
    win.show();win.setAlwaysOnTop(true,'screen-saver');win.moveTop();win.focus();
    return win.getNativeWindowHandle().readBigUInt64LE().toString();
  });
  await page.waitForTimeout(350);
  // Track progress in React, but do not let its offscreen workbench paint over SDL.
  const main=page.locator('.workbench-shell > .main');
  const indicator=main.locator('.workspace-project .dirty-dot');
  await expect(indicator).toHaveCount(1);
  const report=require('node:child_process').execFileSync('powershell.exe',[
    '-NoProfile','-NonInteractive','-File',path.join(__dirname,'test-reader-turns.ps1'),handle,String(pid),dir
  ],{windowsHide:true,timeout:42000,encoding:'utf8'}).trim();
  console.log(report);
  await page.waitForTimeout(1100);
  const advanced=beat().ordinal-ordinal;
  console.log('advanced',advanced);
  assert.equal(advanced,24,'Each reader click should advance exactly one page');
  assert.ok(Number(/frames=(\d+)/.exec(report)?.[1])>120,'Too few frames sampled');
  await expect(main).toBeHidden();
  assert.match(report,/bad=0\b/,'Reader flashed dark rectangles on page changes');
  await clickTitlebar(app,page,[79,41]);
  await page.waitForSelector('.in-library');
  await expect(main).toBeVisible();
}
async function run(){
 console.log(dir);
 const exe=process.argv[2]==='--turns'?null:process.argv[2];
 const app=await _electron.launch({executablePath:exe?path.resolve(exe):require('electron'),args:exe?[]:[root],cwd:root,
   env:{...process.env,INKSCENE_TEST_USER_DATA:dir,APPDATA:dir,LOCALAPPDATA:dir}});
 const errors=[];
 try {
   const page=await app.firstWindow();
   page.setDefaultTimeout(12000);
   page.on('pageerror',e=>errors.push(e.message));
   await page.waitForSelector('.bookshelf-page');
   await app.evaluate(({dialog},folder)=>{
     let n=0;dialog.showSaveDialog=async()=>({canceled:false,filePath:folder+'/' + (++n) + '.inkscene'});
   },dir);
   for(const [img,title] of [['g50','长夜列车'],['g23','雪线以北'],['g0','旧城夜话'],['g68','雾隐森林'],['g45','山海之间'],['g129','旧巷来信']]){
     const body=turns
       ? Array.from({length:64},(_,i)=>'信的第'+(i+1)+'页写着往事，巷内的灯一直亮着。')
       : ['远处传来一阵笛声。她停下脚步，展开了手中的信。','第二章　离别','天渐渐亮了。'];
     const book=apiBook.createProject(['第一章　远方来信','她走进旧巷，街角亮起一盏灯。',...body].join('\n'),title);
     book.readingMode='text';
     const alley=img==='g129';
     const bytes=fs.readFileSync(alley?path.join(root,'src/renderer/assets/alley-preview.png'):path.join(root,'docs/ui-concepts/widescreen/art',img+'.jpg'));
     book.readingProgress={...book.readingProgress,paragraphIdx:2,liveSourceStart:book.novel.paragraphs[2].start,timestamp:new Date().toISOString()};
     book.visualStyle.status='approved';
     book.scenes=[{id:'scene-1',type:'background',paragraphStartIdx:1,paragraphEndIdx:turns?book.novel.paragraphs.length:3,promptStatus:'approved',promptVersion:1,prompt:'旧巷远景',location:'旧巷',
      evidenceRefs:[{paragraphId:'p-1',quote:'她走进旧巷，街角亮起一盏灯。'}],
      image:{dataUrl:(alley?'data:image/png;base64,':'data:image/jpeg;base64,')+bytes.toString('base64'),meta:{id:'shot',kind:'scene',status:'approved',styleVersion:book.visualStyle.version,promptVersion:1}}}];
     const r=await page.evaluate(book=>window.inkscene.saveProject(book,true),book);
     assert.ok(r.ok,r.error);
   }
   await page.reload();
   await expect(page.locator('.wide-card img')).toHaveCount(6);
   await page.waitForTimeout(400);
   const snap=name=>!turns && page.screenshot({path:path.join(dir,name+'.png')});
   await snap('library');
   await page.locator('.wide-card').first().click();
   await page.waitForTimeout(850);
   await snap('details');
   await clickTitlebar(app, page, page.locator('.story-menu[open] .story-bar button'));
   await expect(page.locator('.story-menu[open]')).toHaveCount(0);
   await page.locator('.wide-card').first().click();
   await page.click('.story-options .suggested');
   await page.waitForSelector('.story-stage.mounted',{timeout:45000});
   if(turns) {
     await page.waitForTimeout(1600);
     await checkPageTurns(app,page);
     assert.deepEqual(errors,[]);
     console.log('PASS page turns, visible native frames, return to library');
     return;
   }
   await checkVisibleFrame(app, page, dir, 'initial');
   await page.waitForTimeout(3800);
   await checkVisibleFrame(app, page, dir, 'immersive');
   const back=()=>clickTitlebar(app, page, [79,41]);
   await back();
   await page.waitForSelector('.in-library');
   await page.locator('.wide-play').first().click();
   await page.locator('.story-options .suggested').click();
   await page.waitForSelector('.story-stage.mounted',{timeout:35000});
   const full=()=>app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].isFullScreen());
   const min=()=>app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].isMinimized());
   assert.equal(await min(),false);
   const max=()=>app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].isMaximized());
   const maximize=()=>clickTitlebar(app,page,[-92,41]);
   await maximize();await expect.poll(max).toBe(true);
   await page.waitForTimeout(650);
   await maximize();await expect.poll(max).toBe(false);
   await page.waitForTimeout(650);
   const toggle=()=>clickTitlebar(app, page, [-203,41]);
   await toggle();await expect.poll(full).toBe(true);
   await page.waitForTimeout(1500);
   console.log('Fullscreen bounds', await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].getContentBounds()));
   await checkVisibleFrame(app, page, dir, 'fullscreen');
   await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].setFullScreen(false));
   await page.waitForTimeout(1200);
   await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].setSize(1520,640));
   await page.waitForTimeout(700);
   await checkVisibleFrame(app, page, dir, 'panorama');
   await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].setSize(960,650));
   await page.waitForTimeout(700);
   await checkVisibleFrame(app, page, dir, 'resized');
   await back();
   await page.waitForSelector('.in-library');
   await page.locator('.wide-play').first().click();
   await page.locator('.story-options .suggested').click();
   await page.waitForSelector('.story-stage.mounted',{timeout:35000});
   await checkVisibleFrame(app, page, dir, 'reopened');
   await clickTitlebar(app, page, [-291,41]);
   await page.waitForSelector('.editor-header');
   assert.deepEqual(errors,[]);
   console.log('PASS six posters, details, actual host, maximize/restore, fullscreen, resize, return, re-entry and editor');
 }finally{
   await app.close();
 }
}
run().catch(err=>{console.error(err);process.exitCode=1});