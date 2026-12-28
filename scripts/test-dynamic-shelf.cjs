// Exercise the desktop storage worker, IPC and actual renderer in a disposable profile.
const fs=require('node:fs'), path=require('node:path');
const { _electron, expect }=require('@playwright/test');
const root=path.resolve(__dirname,'..'), base=path.join(root,'.task');
fs.mkdirSync(base,{recursive:true});
const dir=fs.mkdtempSync(path.join(base,'dynamic-'));
const fixture=path.join(dir,'fixture.cjs');
require('esbuild').buildSync({stdin:{contents:[
  'export {createProject} from "./src/shared/project-utils";',
  'export {writeProjectBundle} from "./src/main/project-bundle";',
  'export {snapshotKey} from "./src/main/work-snapshots";'
].join('\n'),resolveDir:root},platform:'node',bundle:true,outfile:fixture});
const {createProject,writeProjectBundle,snapshotKey}=require(fixture);
const stories=[
  ['雨巷初遇','第二章　檐下听雨','雨落在青石板上。隔着一层薄薄的水雾，我又看见了那柄红伞。',42,'alley'],
  ['山海之间','第三章　灯塔','天亮时，海风又穿过了白色的灯塔。',78,'radio'],
  ['雾隐森林','第一章　白鹿','薄雾消散之际，一只白鹿从枝叶间抬起头来。',22,'stag'],
  ['长夜列车','第二章　夜曲','一支温柔的曲子从车厢尽头传来。',67,'violin'],
  ['沙海古城','第一章　风起','落日把风中的细沙照成了金色。',13,'oasis'],
  ['雪线以北','第三章　回程','雪落在肩上，群山寂静无声。',100,'snow']
];
async function library(app){
  const tiles=await app.evaluate(({nativeImage},file)=>{
    const sheet=nativeImage.createFromPath(file);
    const {width,height}=sheet.getSize(),w=Math.floor(width/2),h=Math.floor(height/3);
    return Array.from({length:6},(_,i)=>sheet.crop({x:w*(i%2)+3,y:h*Math.floor(i/2)+3,width:w-6,height:h-6}).toDataURL());
  },path.join(root,'docs/ui-concepts/glass/covers.png'));
  const index=[];
  const image=file=>'data:image/png;base64,'+fs.readFileSync(path.join(root,'docs/ui-concepts',file+'.png')).toString('base64');
  for(const [i,[title,chapter,text,progress,shot]] of stories.entries()){
    const book=createProject([chapter,'开篇。',text,'未读的段落。'].join('\n'),title);
    book.readingMode='text';
    book.visualStyle.status='approved';
    const scene=(n,dataUrl,key)=>({id:'scene-'+(n+1),type:n?'illustration':'background',closeup:!!n,
      paragraphStartIdx:n,paragraphEndIdx:n+1,promptStatus:'approved',promptVersion:1,prompt:'山水',location:'室外',
      image:{dataUrl,meta:{id:key,kind:'scene',status:'approved',styleVersion:book.visualStyle.version,promptVersion:1}}});
    book.scenes=[scene(0,i?tiles[i]:image('glass/rain'),'first'),scene(1,image('dynamic/'+shot),shot),scene(3,tiles[0],'later')];
    book.readingProgress={paragraphIdx:2,timestamp:'2026-01-01T00:00:00Z'};
    const filePath=path.join(dir,i+'.inkscene');
    await writeProjectBundle(filePath,book);
    index.push({id:String(i+1).padStart(32,'0'),filePath,recoveryKey:snapshotKey(book),title,chapter,progress,readingMode:'text'});
  }
  fs.writeFileSync(path.join(dir,'recent-projects.json'),JSON.stringify(index));
}

async function run(){
  console.log(dir);
  const exe=process.argv[2];
  const app=await _electron.launch({executablePath:exe?path.resolve(exe):require('electron'),args:exe?[]:[root],cwd:root,
    env:{...process.env,INKSCENE_TEST_USER_DATA:dir,APPDATA:dir,LOCALAPPDATA:dir}});
  try{
    const page=await app.firstWindow(), errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    page.setDefaultTimeout(10000);
    const resize=(w,h)=>app.evaluate(({BrowserWindow},s)=>BrowserWindow.getAllWindows()[0].setSize(...s),[w,h]);
    const click=name=>page.getByRole('button',{name,exact:true}).click();
    const frame=page.locator('.shelf-exposure').last();
    const expectFrame=name=>expect(frame).toHaveAttribute('data-frame',name);
    const snap=async name=>{
      await page.waitForTimeout(1050);
      await page.screenshot({path:path.join(dir,name+'.jpg'),quality:93});
      expect(await page.locator('main.content').evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);
    };
    await page.waitForSelector('.cinema-shelf');
    await library(app);
    await resize(1440,900);
    await page.reload();
    await expect(page.locator('.wide-card img')).toHaveCount(6);
    await expectFrame('scene-2@alley');
    await expect(page.locator('.cinema-copy p')).toHaveText(stories[0][2]);
    await snap('immersive');
    await click('删除作品');
    const deletion=page.getByRole('dialog',{name:'删除作品'});
    await expect(deletion).toContainText('雨巷初遇');
    await expect(deletion.getByRole('checkbox')).not.toBeChecked();
    await snap('delete-confirm');
    await deletion.getByRole('button',{name:'取消'}).click();
    const cards=page.locator('.wide-card');
    await cards.nth(1).hover();
    await page.mouse.move(24,180);
    await page.waitForTimeout(330);
    await expectFrame('scene-2@alley');
    await cards.nth(1).hover();
    await expectFrame('scene-2@radio');
    expect(await page.locator('.shelf-exposure').count()).toBeGreaterThan(1);
    await page.mouse.move(24,180);
    await snap('hover');
    await expect(page.locator('.shelf-exposure')).toHaveCount(1);
    await click('暂停背景动效');
    await expect(frame.locator('img')).toHaveCSS('animation-play-state','paused');
    await click('书库预览画面');
    await expect(page.locator('.cinema-picker button')).toHaveCount(3);
    await snap('picker');
    await page.getByRole('button',{name:'场景封面'}).hover();
    await expect(page.locator('.cinema-sample .shelf-exposure').last()).toHaveAttribute('data-frame','cover');
    await click('场景封面');
    await expectFrame('cover');
    await page.reload();
    await expectFrame('scene-2@alley');
    await page.keyboard.press('ArrowRight');
    await expectFrame('cover');
    await click('书库预览画面');
    await click('自动选择最近的特写');
    await expectFrame('scene-2@radio');
    await click('开启背景动效');
    await expect(frame.locator('img')).toHaveCSS('animation-play-state','running');
    await click('上一部');
    await expectFrame('scene-2@alley');
    await click('网格');
    await page.mouse.move(24,180);
    await snap('grid');
    await cards.nth(2).hover();
    await expectFrame('scene-2@stag');
    await click('外观设置');
    await snap('preferences');
    await page.keyboard.press('Escape');
    await click('沉浸');
    await resize(800,600);
    await page.emulateMedia({reducedMotion:'reduce'});
    await click('下一部');
    await expectFrame('scene-2@violin');
    await expect(frame.locator('img')).toHaveCSS('animation-name','none');
    await snap('small');
    await click('章节目录');
    await expect(page.getByRole('dialog',{name:'章节目录'})).toBeVisible();
    await page.keyboard.press('Escape');
    await page.locator('.cinema-cta .wide-play').click();
    await page.locator('.story-options .suggested').click();
    await page.waitForSelector('.story-stage.mounted',{timeout:45000});
    async function readerAction(kind, point) {
      await expect.poll(()=>app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].isEnabled())).toBe(true);
      if (!process.argv.includes('--session-only')) {
        await require('./check-embedded-frame.cjs')(app,page,dir,kind);
        return require('./click-test-titlebar.cjs')(dir,app,page,point);
      }
      // No desktop input on locked hosts. Exercise the real session bridge
      // from this throwaway reader only, without asserting desktop composition.
      const runtime = path.join(dir, 'runtime-reader');
      const read = file=>JSON.parse(fs.readFileSync(file,'utf8'));
      const last = read(path.join(runtime, 'last-reader.json'));
      const game = path.join(runtime, last.projectKey, last.scriptVersion+'-'+last.source);
      const bridge = read(path.join(game,'inkscene-live-session.json'));
      expect(bridge.origin).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
      const beat = read(path.join(game,'inkscene-reader-heartbeat.json'));
      expect(beat.sessionId).toBe(bridge.sessionId);
      expect(beat.ordinal).toBe(2);
      const res = await fetch(bridge.origin+'/v1/reader-event', {method:'POST',redirect:'error',
        headers:{Authorization:'Bearer '+bridge.token,'X-InkScene-Session':bridge.sessionId,
          'X-InkScene-Project':Buffer.from(bridge.projectId).toString('base64url'),
          'X-InkScene-Source':bridge.sourceFingerprint,'Content-Type':'application/json'},
        body:JSON.stringify({kind,sequence:10})});
      expect(res.ok).toBe(true);
      console.log('PASS active reader, enabled host and session command',kind,'(no desktop input)');
    }
    await readerAction('return',[79,41]);
    await page.waitForSelector('.in-library');
    await expect(page.locator('.cinema-copy h2')).toHaveText('长夜列车');
    // Reopening the library puts the last read title first. Choose a different one by name.
    await click('查看《雨巷初遇》');
    // A bookmark confirmed on disk should not require discarding any edits.
    page.once('dialog',async dialog=>{errors.push(dialog.message());await dialog.dismiss();});
    await page.locator('.story-options .suggested').click();
    await page.waitForSelector('.story-stage.mounted',{timeout:45000});
    await readerAction('review',[-291,41]);
    await page.waitForSelector('.editor-header');
    await expect(page.locator('.editor-header h1')).toContainText('雨巷初遇');
    await expectFrame('scene-2@alley');
    await expect(page.locator('.workspace-scenery img').last()).toHaveCSS('animation-name','none');
    await snap('small-editor');
    expect(errors).toEqual([]);
    console.log('PASS');
  } catch(error) {
    await app.windows()[0]?.screenshot({path:path.join(dir,'failure.jpg')}).catch(()=>{});
    throw error;
  } finally {await app.close()}
}
run().catch(e=>{console.error(e);process.exitCode=1});
