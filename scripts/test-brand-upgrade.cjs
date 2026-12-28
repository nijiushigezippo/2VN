// Cross-release round trip using disposable data and the previous packaged writer.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {_electron,expect}=require('@playwright/test');
const root=path.resolve(__dirname,'..'),base=path.join(root,'.task');
const [previous,current]=process.argv.slice(2).map(f=>path.resolve(f));
if(!previous||!current)throw Error('Pass the old and new desktop executables.');
fs.mkdirSync(base,{recursive:true});
const dir=fs.mkdtempSync(path.join(base,'brand-test-'));
const fixture=path.join(dir,'fixture.cjs');
require('esbuild').buildSync({stdin:{contents:[
  'export * from "./tests/helpers/visual-fixture";',
  'export {createProject} from "./src/shared/project-utils";',
  'export {readProjectBundle} from "./src/main/project-bundle";'
].join('\n'),resolveDir:root},platform:'node',bundle:true,outfile:fixture});
const f=require(fixture);
const oldFile=path.join(dir,'回声.inkscene'),newFile=path.join(dir,'回声.2VN');
const book=f.approvedBaseProject('序章\n潮水退去。\n林溪推开窗。\n月光落在桌上。');
book.name='回声';
book.novel=f.createProject(book.novel.fullText,book.name).novel;
book.readingMode='production';
book.readingProgress={paragraphIdx:2,timestamp:new Date().toISOString()};
async function start(executablePath,file,check){
  const app=await _electron.launch({executablePath,cwd:root,
    env:{...process.env,INKSCENE_TEST_USER_DATA:dir,APPDATA:dir,LOCALAPPDATA:dir}});
  try{
    await app.evaluate(({app,dialog},{dir,file})=>{
      if(app.getPath('userData')!==dir)throw Error('Test profile is not isolated');
      globalThis.fetch=()=>{throw Error('offline')};
      dialog.showSaveDialog=async options=>{
        globalThis.saveOptions=options;
        return {canceled:false,filePath:file};
      };
    },{dir,file});
    const page=await app.firstWindow();
    await page.waitForFunction(()=>!!window.inkscene);
    const api=async(name,...args)=>{
      const r=await page.evaluate(([fn,...params])=>window.inkscene[fn](...params),[name,...args]);
      assert.ok(r.ok,r.error);
      return r.data;
    };
    await check(api,page,app);
  }finally{await app.close();}
}
(async()=>{
  console.log(dir);
  await start(previous,oldFile,async api=>{
    assert.equal((await api('saveProject',book,false)).filePath,oldFile);
  });
  const original=fs.readFileSync(oldFile);
  const before=await f.readProjectBundle(oldFile);
  assert.ok(before.characters[0].basePortrait);
  await start(current,newFile,async(api,page,app)=>{
    assert.equal(await page.title(),'2VN');
    assert.equal(await app.evaluate(({app})=>app.getName()),'2VN');
    await expect(page.locator('.cinema-brand .vn-wordmark')).toBeVisible();
    const [entry]=await api('listRecentProjects');
    assert.equal(entry.filePath,oldFile);
    const {project}=await api('openRecentProject',entry.id);
    assert.equal(project.readingProgress.paragraphIdx,2);
    assert.equal((await api('saveProject',project,true)).filePath,newFile);
    const options=await app.evaluate(()=>globalThis.saveOptions);
    assert.equal(path.basename(options.defaultPath),'回声.2VN');
    assert.deepEqual(options.filters[0].extensions,['2VN']);
    await page.locator('.wide-card').first().hover();
    await page.getByRole('button',{name:'编辑项目《回声》'}).click();
    await expect(page.locator('.workspace-brand .vn-wordmark')).toBeVisible();
    await page.screenshot({path:path.join(dir,'editor.png')});
  });
  assert.deepEqual(fs.readFileSync(oldFile),original);
  const after=await f.readProjectBundle(newFile);
  assert.equal(after.novel.fullText,before.novel.fullText);
  assert.deepEqual(after.characters[0].basePortrait,before.characters[0].basePortrait);
  assert.deepEqual(after.readingProgress,before.readingProgress);
  await start(current,newFile,async api=>{
    const entries=await api('listRecentProjects');
    assert.equal(entries.length,2);
    for(const entry of entries){
      const opened=await api('openRecentProject',entry.id);
      assert.equal(opened.project.readingProgress.paragraphIdx,2);
      assert.equal(opened.project.novel.fullText,book.novel.fullText);
    }
  });
  console.log('PASS previous release -> 2VN: shelf, logo, old file unchanged, text, image, progress, Save As and reopen');
})().catch(e=>{console.error(e);process.exitCode=1});
