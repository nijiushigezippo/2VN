// Only disposable projects and an intercepted OS recycle-bin boundary are used.
const fs=require('node:fs'),path=require('node:path'),{createHash}=require('node:crypto');
const {_electron,expect}=require('@playwright/test');
const root=path.resolve(__dirname,'..'),base=path.join(root,'.task');
fs.mkdirSync(base,{recursive:true});
const dir=fs.mkdtempSync(path.join(base,'remove-ui-'));
const fixture=path.join(dir,'fixture.cjs');
require('esbuild').buildSync({stdin:{contents:[
  'export {createProject} from "./src/shared/project-utils";',
  'export {writeProjectBundle} from "./src/main/project-bundle";',
  'export {snapshotKey} from "./src/main/work-snapshots";',
  'export {bookPathKey} from "./src/main/portable-profile";'
].join('\n'),resolveDir:root},platform:'node',bundle:true,outfile:fixture});
const {createProject,writeProjectBundle,snapshotKey,bookPathKey}=require(fixture);

async function run() {
  console.log(dir);
  const index=path.join(dir,'recent-projects.json');
  const read=()=>JSON.parse(fs.readFileSync(index,'utf8'));
  const records=[];
  for (const [i,title] of ['长夜列车','雨巷初遇','山海之间','旧版作品'].entries()){
    const filePath=path.join(dir,i===3?'legacy.json':i+(i===1?'.inkscene':'.2VN'));
    const book=createProject('第一章　初遇\n故事从这里开始。\n'+title,title);
    book.readingMode='text';
    if(i===3)fs.writeFileSync(filePath,JSON.stringify(book));
    else await writeProjectBundle(filePath,book);
    records.push({id:createHash('sha256').update(bookPathKey(filePath)).digest('hex').slice(0,32),filePath,
      recoveryKey:snapshotKey(book),title,chapter:'第一章　初遇',progress:[10,35,100,12][i],readingMode:'text'});
  }
  fs.writeFileSync(index,JSON.stringify(records));
  const exe=process.argv[2];
  const app=await _electron.launch({executablePath:exe?path.resolve(exe):require('electron'),args:exe?[]:[root],
    cwd:root,env:{...process.env,INKSCENE_TEST_USER_DATA:dir,APPDATA:dir,LOCALAPPDATA:dir}});
  const page=await app.firstWindow(),errors=[];
  try {
    await app.evaluate(({shell})=>{
      globalThis.recycled=[];
      globalThis.failMove=true;
      shell.trashItem=async file=>{
        if(globalThis.failMove)throw Error('Test: Recycle Bin unavailable');
        globalThis.recycled.push(file);
      };
    });
    const moves=()=>app.evaluate(()=>globalThis.recycled);
    page.on('pageerror',e=>errors.push(e.message));
    page.setDefaultTimeout(8500);
    const btn=name=>page.getByRole('button',{name,exact:true});
    const click=name=>btn(name).click();
    const modal=page.getByRole('dialog',{name:'删除作品',exact:true});
    const mark=modal.getByRole('checkbox');
    const covers=page.locator('.wide-card');
    await expect(covers).toHaveCount(4);
    await click('下一部');
    await click('删除作品');
    await expect(modal).toContainText('雨巷初遇');
    await mark.check();
    await page.keyboard.press('ArrowRight');
    await expect(modal).toContainText('雨巷初遇');
    await page.keyboard.press('Escape');
    expect(read()).toHaveLength(4);
    await click('删除作品');
    await expect(mark).not.toBeChecked();
    await click('从书库移除');
    await expect(covers).toHaveCount(3);
    await expect(page.locator('.cinema-copy h2')).toHaveText('山海之间');
    expect(fs.existsSync(records[1].filePath)).toBe(true);
    expect(await moves()).toEqual([]);
    await page.reload();
    await expect(covers).toHaveCount(3);
    await click('网格');
    await click('已读完');
    await expect(covers).toHaveCount(1);
    await click('删除作品');
    await mark.check();
    await click('移至回收站');
    await expect(page.locator('.workspace-error')).toContainText('作品仍在书库');
    expect(read().map(b=>b.title)).toEqual(['长夜列车','山海之间','旧版作品']);
    await page.locator('.workspace-error button').click();
    await app.evaluate(()=>{globalThis.failMove=false});
    await click('删除作品');
    await mark.check();
    await click('移至回收站');
    await expect(covers).toHaveCount(0);
    await expect(btn('删除作品')).toBeDisabled();
    expect(await moves()).toEqual([records[2].filePath]);
    await click('全部');
    await click('沉浸');
    await expect(covers).toHaveCount(2);
    await covers.first().hover();
    await click('编辑项目《长夜列车》');
    await page.waitForSelector('.editor-header');
    await click('我的书架');
    await click('删除作品');
    await expect(modal).toContainText('长夜列车');
    await click('从书库移除');
    await expect(covers).toHaveCount(1);
    await expect(page.locator('.cinema-copy h2')).toHaveText('旧版作品');
    expect(fs.existsSync(records[0].filePath)).toBe(true);
    await click('删除作品');
    await mark.check();
    const legacy=fs.readFileSync(records[3].filePath);
    fs.writeFileSync(records[3].filePath,JSON.stringify(createProject('另一部作品。','同名文件')));
    await click('移至回收站');
    await expect(page.locator('.workspace-error')).toContainText('无法验证');
    expect(await moves()).toHaveLength(1);
    await page.locator('.workspace-error button').click();
    fs.writeFileSync(records[3].filePath,legacy);
    await click('删除作品');
    await mark.check();
    await click('移至回收站');
    await expect(btn('删除作品')).toBeDisabled();
    await expect(page.locator('.cinema-location')).toContainText('内置演示作品');
    expect(await moves()).toEqual([records[2].filePath,records[3].filePath]);
    expect(read()).toEqual([]);
    expect(errors).toEqual([]);
    console.log('PASS cancel, selection, persistence, active book, filtered grid, rollback, identity check and project-only trash requests');
  }catch(error){
    await page.screenshot({path:path.join(dir,'failure.jpg')}).catch(()=>{});
    throw error;
  }finally{await app.close()}
}
run().catch(error=>{console.error(error);process.exitCode=1});

