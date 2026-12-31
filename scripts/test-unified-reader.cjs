// Real renderer, main process and Ren'Py. Only disposable, offline projects.
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { _electron, expect } = require('@playwright/test');
const seedLibrary = require('./ui-test-library.cjs');
const root = path.resolve(__dirname, '..');
const base = path.join(root, '.task');
fs.mkdirSync(base, {recursive:true});
const dir = fs.mkdtempSync(path.join(base, 'unified-reader-'));
const index = () => JSON.parse(fs.readFileSync(path.join(dir,'recent-projects.json'),'utf8'));
const entry = () => index().find(book=>book.title==='白塔');
const config = path.join(dir,'settings.json');
const settings = {schemaVersion:1, readingEngine:'classic', fontSize:24};
const errors = [];

async function launch(test) {
  const app = await _electron.launch({executablePath:require('electron'),args:[root],cwd:root,
    env:{...process.env, INKSCENE_TEST_USER_DATA:dir, APPDATA:dir, LOCALAPPDATA:dir}});
  const p = await app.firstWindow();
  p.setDefaultTimeout(9000);
  try {
    assert.equal(await app.evaluate(({app})=>{
      globalThis.fetch = async()=>{throw Error('offline')};
      return app.getPath('userData');
    }),dir);
    await p.route(/^https?:/,r=>r.abort());
    p.on('pageerror',e=>errors.push(e.message));
    p.on('dialog',d=>d.dismiss().catch(()=>{}));
    const el=s=>p.locator(s);
    const click=name=>p.getByRole('button',{name,exact:true}).click();
    const edit=async title=>{
      await click('编辑项目《'+title+'》');
      await expect(el('.editor-header')).toContainText(title);
    };
    const jump=async()=>{
      await p.keyboard.press('Control+k');
      await el('.quick-search input').fill('白夜');
      await p.keyboard.press('Enter');
    };
    const leave=async()=>{
      await p.evaluate(()=>window.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape'})));
      await el('.story-stage').waitFor({state:'detached',timeout:18000});
      await el('.cinema-shelf').waitFor();
    };
    const mounted=()=>el('.story-stage.mounted').waitFor({timeout:50000});
    const guard=()=>p.evaluate(()=>!window.dispatchEvent(new Event('beforeunload',{cancelable:true})));
    await el('.cinema-shelf').waitFor();
    await p.waitForTimeout(500);
    await test({p,el,click,edit,jump,mounted,leave,guard});
    assert.deepEqual(errors,[]);
  } catch (error) {
    console.log('Profile', dir, errors, (await p.locator('body').innerText()).slice(0,360));
    throw error;
  } finally { await app.close(); }
}

async function main() {
  const books=await seedLibrary(dir,['白塔','远山'],(book,i)=>{
    if(!i) book.readingMode='production';
    if(!i) book.scenes=[{id:'scene-1',type:'illustration',summary:'钟声',location:'塔楼',
      paragraphStartIdx:3,paragraphEndIdx:4,promptStatus:'approved',promptVersion:1,prompt:'钟楼的铜钟'}];
  });
  const original=fs.readFileSync(books[0].filePath);
  fs.writeFileSync(config,JSON.stringify({...settings,renpy:{sdkDirectory:path.join(dir,'missing-sdk')}}));
  await launch(async({p,el,click,edit,jump,guard})=>{
    await edit('白塔');
    await el('.editor-tabs').getByRole('button',{name:/重点特写/}).click();
    await click('查看原文 · 第 4 段');
    await expect(el('.source-excerpt section[aria-current=true]')).toContainText('第3声钟响');
    await expect(el('.source-excerpt section')).toHaveCount(3);
    await p.keyboard.press('Escape');
    await expect(el('.source-excerpt')).toHaveCount(0);
    assert.equal(entry().position,undefined);
    await jump();
    await expect(el('.reader-recovery')).toContainText('SDK');
    await click('本次使用独立窗口');
    await expect(el('.reader-recovery')).toContainText('SDK');
    await expect(el('.reader-recovery button')).toHaveCount(2);
    await click('检查 Ren’Py 设置');
    await expect(p.getByTestId('renpy-settings-section')).toHaveAttribute('open','');
    assert.equal(entry().position,undefined);
    assert.equal(entry().progress,0);
    assert.equal(await guard(),false);
    console.log('PASS local excerpt, missing SDK, retry, unchanged bookmark');
  });
  fs.writeFileSync(config,JSON.stringify(settings));
  await launch(async({p,el,click,edit,jump,mounted,leave,guard})=>{
    assert.equal(await p.evaluate(async()=>(await window.inkscene.getSettings()).data.settings.readingEngine),'live');
    await edit('白塔');
    await jump();
    await mounted();
    await expect.poll(()=>entry().position?.paragraphIdx).toBe(19);
    await leave();
    assert.equal(await guard(),false);
    await edit('远山');
    await expect(el('.recovery-options')).toHaveCount(0);
    console.log('PASS migrated setting, chapter jump to real Ren’Py, no exit or switch warning');
  });
  await launch(async({p,el,click,edit,mounted,leave,guard})=>{
    await edit('白塔');
    assert.equal(await guard(),false);
    await click('我的书架');
    await edit('远山');
    await click('我的书架');
    await click('查看《白塔》');
    await el('.story-options').getByRole('button',{name:/从头开始|重新体验/}).click();
    await mounted();
    await expect.poll(()=>entry().position?.paragraphIdx).toBe(0);
    assert.ok(entry().position.furthestSourceStart>0);
    await leave();
    assert.ok(fs.readFileSync(books[0].filePath).equals(original));
    console.log('PASS persisted bookmark, restart, high-water mark and original file preservation');
    await edit('白塔');
    await p.getByLabel(/防剧透/).first().check();
    assert.equal(await guard(),true);
    await click('我的书架');
    await click('编辑项目《远山》');
    await click('留在当前作品');
    assert.ok(fs.readFileSync(books[0].filePath).equals(original));
    await click('编辑项目《远山》');
    await click('保存并切换');
    await el('.editor-header').waitFor();
    assert.ok(!fs.readFileSync(books[0].filePath).equals(original));
    assert.equal(await guard(),false);
    console.log('PASS edit guard, cancel and save before switching');
  });
}
main().catch(e=>{console.error(e);process.exitCode=1});
