// Electron desktop regression with a private library. Does not open real user files.
const fs = require('node:fs');
const path = require('node:path');
const { _electron, expect } = require('@playwright/test');
const root = path.resolve(__dirname, '..');
fs.mkdirSync(path.join(root, '.task'), {recursive:true});
const work = fs.mkdtempSync(path.join(root, '.task/ui-shelf-'));
const write = (name, value) => fs.writeFileSync(path.join(work,name), JSON.stringify(value));
const exe = process.argv[2];
async function run() {
  console.log(work);
  const app = await _electron.launch({executablePath:exe ? path.resolve(exe) : require('electron'),args:exe ? [] : [root],
    cwd:root,env:{...process.env,INKSCENE_TEST_USER_DATA:work, APPDATA:work, LOCALAPPDATA:work}});
  try {
    const page = await app.firstWindow();
    page.setDefaultTimeout(5500);
    const errors = [];
    page.on('pageerror',e=>errors.push(e.message));
    const click = name => page.getByRole('button',{name,exact:true}).click();
    const snap = async name => {
      await page.waitForTimeout(440);
      await page.screenshot({path:path.join(work,name+'.png')});
      expect(await page.evaluate(()=>document.querySelector('.content').scrollWidth <= document.querySelector('.content').clientWidth)).toBe(true);
    };
    const checkDetailBack = async name => {
      await page.locator('.wide-card').first().click();
      const back = page.locator('.story-detail[open] .detail-back');
      await expect(back).toBeVisible();
      await expect(back).toHaveCSS('top','24px');
      await expect(back).toHaveCSS('left','24px');
      await page.waitForTimeout(350);
      await snap(name);
      await back.click();
      await expect(page.locator('.story-detail[open]')).toHaveCount(0);
    };
    await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].setContentSize(1280,800));
    await page.locator('.bookshelf-hero').waitFor();
    await expect(page.getByRole('button',{name:'删除作品',exact:true})).toBeDisabled();
    await snap('welcome');
    await checkDetailBack('detail');
    const recent = ['白夜来信','雨巷初遇','海岸以北','山中旧事','长书名测试与窗口边界检查'.repeat(5)].map((title,i)=>({
      title,id:String(i).padStart(32,'0'),filePath:path.join(work,i+'.inkscene'),progress:[42,18,67,100,0][i],
      chapter:['第十二章　未寄出的信','第三章　青石桥','第七章　灯塔','终章　归途',''][i],
      readingMode:['continuous','instant','production','text','instant'][i]
    }));
    write('recent-projects.json',recent);
    await page.reload();
    await expect(page.locator('.shelf-entry')).toHaveCount(5);
    await page.locator('.poster-fav').first().click();
    await click('收藏');
    await expect(page.locator('.shelf-entry')).toHaveCount(1);
    await click('全部');
    await page.locator('.wide-card').first().click();
    await page.locator('.story-detail[open]').waitFor();
    await page.keyboard.press('Escape');
    await click('网格');
    await expect(page.locator('.mode-grid .shelf-entry')).toHaveCount(5);
    await click('沉浸');
    await click('删除作品');
    await expect(page.locator('.cinema-removal')).toContainText('白夜来信');
    await page.keyboard.press('Escape');
    await expect(page.locator('.shelf-entry')).toHaveCount(5);
    await snap('shelf');
    await click('阅读中');
    await expect(page.locator('.shelf-entry')).toHaveCount(3);
    await click('已读完');
    await expect(page.locator('.shelf-entry')).toHaveCount(1);
    await click('全部');
    await page.keyboard.press('Control+k');
    await page.getByRole('searchbox').fill('山中');
    await expect(page.locator('.quick-result')).toHaveCount(1);
    await page.keyboard.press('Escape');
    await click('后台任务');
    await expect(page.locator('.task-drawer')).toContainText('暂无任务');
    await page.keyboard.press('Escape');
    await click('导入小说');
    await snap('import');
    await page.locator('.paste-area').fill('第一章　未寄出的信\n夜里两点，信箱响了一声。');
    await click('下一步 · 选择模式');
    await expect(page.getByRole('radio',{name:'畅读模式'})).toBeChecked();
    await snap('mode');
    await page.getByRole('radio',{name:'即读模式'}).focus();
    await page.keyboard.press('End');
    await expect(page.getByRole('radio',{name:'制作模式'})).toBeChecked();
    await click('取消');
    await click('打开演示项目');
    await page.locator('.editor-header').waitFor();
    await snap('editor');
    await click('后台任务');
    await expect(page.locator('.task-line')).toHaveCount(4);
    await snap('tasks');
    await page.keyboard.press('Escape');
    await click('设置');
    await snap('settings');
    await page.locator('.settings-jumps').getByText('阅读偏好').click();
    await page.waitForTimeout(1100);
    await expect(page.getByTestId('reader-engine-settings')).toBeInViewport();
    await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].setSize(800,600));
    await page.emulateMedia({reducedMotion:'reduce'});
    await click('我的书架');
    await snap('small');
    await checkDetailBack('small-detail');
    await click('导入小说');
    await snap('small-import');
    expect(errors).toEqual([]);
    console.log('PASS');
  } finally {await app.close()}
}
run().catch(e=>{console.error(e);process.exitCode=1});
