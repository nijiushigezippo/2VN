// Check the shipping UI with a fresh profile and the offline bundled story only.
const fs=require('node:fs'),path=require('node:path');
const { _electron,expect }=require('@playwright/test');
const root=path.resolve(__dirname,'..'),base=path.join(root,'.task');
fs.mkdirSync(base,{recursive:true});
const dir=fs.mkdtempSync(path.join(base,'glass-ui-'));
async function run(){
  console.log(dir);
  const exe=process.argv[2];
  const app=await _electron.launch({executablePath:exe?path.resolve(exe):require('electron'),args:exe?[]:[root],cwd:root,
    env:{...process.env,INKSCENE_TEST_USER_DATA:dir,APPDATA:dir,LOCALAPPDATA:dir}});
  try{
    const page=await app.firstWindow(),errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    page.setDefaultTimeout(8000);
    const resize=(w,h)=>app.evaluate(({BrowserWindow},dims)=>BrowserWindow.getAllWindows()[0].setSize(...dims),[w,h]);
    const click=name=>page.getByRole('button',{name,exact:true}).click();
    const snap=async name=>{
      await page.mouse.move(5,230);
      await page.waitForTimeout(700);
      await page.screenshot({path:path.join(dir,name+'.jpg'),quality:91});
      const overflow=await page.locator('.page,.import-card,.settings-section,.workspace-toolbar,.art-dialog[open]').evaluateAll(els=>
        els.filter(el=>el.scrollWidth>el.clientWidth+2).map(el=>[el.className,el.scrollWidth-el.clientWidth]));
      expect(overflow,name+' horizontal overflow').toEqual([]);
      expect(await page.locator('.import-card,.settings-section,.asset-gallery article').evaluateAll(els=>
        els.filter(el=>getComputedStyle(el).backgroundImage==='none').map(el=>el.className)),name+' missing glass').toEqual([]);
    };
    await resize(1366,850);
    await page.waitForSelector('.shelf-exposure img');
    await click('导入小说');
    await expect(page.locator('.workspace-scenery img')).toHaveCSS('animation-name','none');
    await snap('import');
    await page.locator('.title-input').fill('冬夜来信');
    await page.locator('.paste-area').fill('第一章　月色\n夜色沉静，远方传来船笛。');
    await click('下一步 · 选择模式');
    await snap('mode');
    await click('取消');
    await click('打开演示项目');
    await page.locator('.editor-header').waitFor();
    await snap('editor');
    const edit=()=>page.locator('.asset-gallery article .art-actions button').first().click();
    await edit();
    await snap('art-dialog');
    await click('更多操作');
    await page.locator('.chars-page').waitFor();
    await snap('characters');
    await click('作品编辑');
    await page.locator('.editor-tabs button').nth(1).click();
    await snap('gallery');
    await edit();
    await click('更多操作');
    await page.locator('.scenes-page').waitFor();
    await snap('scenes');
    await click('作品编辑');
    await click('作品设置');
    await snap('options');
    await page.locator('.project-tools > summary').click();
    await click('全书设定库');
    await page.locator('.worldbible-page').waitFor();
    await snap('world');
    await page.locator('.editor-tools > summary').click();
    await click("Ren'Py 工作区");
    await snap('renpy');
    await click('设置');
    await snap('settings');
    const jump=async name=>{
      const item=page.locator('.settings-jumps').getByRole('button',{name,exact:true});
      await item.click();
      await page.waitForTimeout(1000);
      if(!await item.getAttribute('aria-current'))await snap('missed-section');
      await expect(item).toHaveAttribute('aria-current','location');
    };
    await jump('阅读偏好');
    await expect(page.getByTestId('reader-engine-settings')).toBeInViewport();
    await snap('reading');
    await jump('通用');
    await snap('preferences');
    const blur=page.getByRole('slider',{name:'磨砂强度'});
    await blur.focus();
    await blur.press('ArrowRight');
    await expect(blur).toHaveValue('17');
    await jump('开发者工具');
    await click('生成质量评测');
    await page.locator('.quality-page').waitFor();
    await snap('quality');
    await click('设置');
    await jump('阅读偏好');
    await expect(page.getByTestId('reader-separate')).toBeVisible();
    await click('保存设置');
    await page.waitForTimeout(450);
    await click('沉浸式阅读');
    await page.waitForSelector('.story-stage.mounted',{timeout:45000});
    await expect(page.locator('.workspace-scenery')).toHaveCount(0);
    await page.evaluate(()=>window.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape'})));
    await page.locator('.cinema-shelf').waitFor({timeout:18000});
    await expect(page.locator('.cinema-shelf')).toHaveCSS('--glass-blur','17px');
    await resize(800,600);
    await page.emulateMedia({reducedMotion:'reduce'});
    await click('设置');
    await snap('small-settings');
    await click('作品编辑');
    await snap('small-editor');
    await click('导入小说');
    await snap('small-import');
    expect(errors).toEqual([]);
    console.log('PASS workspace routes, gallery, modal, appearance sync and narrow layout');
  } finally {await app.close()}
}
run().catch(e=>{console.error(e);process.exitCode=1});
