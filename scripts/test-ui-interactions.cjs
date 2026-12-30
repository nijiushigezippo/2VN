// Desktop interaction regressions. No external services, real credentials or user projects.
const fs = require('node:fs');
const path = require('node:path');
const {randomUUID} = require('node:crypto');
const {_electron,expect} = require('@playwright/test');
const seedLibrary = require('./ui-test-library.cjs');
const root = path.resolve(__dirname, '..');
const base = path.join(root, '.task');
fs.mkdirSync(base,{recursive:true});

async function run() {
  const dir = fs.mkdtempSync(path.join(base, 'interactions-'));
  console.log(dir);
  const duplicate = randomUUID(), series = randomUUID();
  const books = await seedLibrary(dir,['春日港口','秋天来信','临时副本甲','临时副本乙','风雪上卷'],(book,i)=>{
    if (i===0) {
      book.readingMode='instant';
      Object.assign(book.visualStyle,{status:'approved',version:1,genre:'现代',era:'现代',region:'江南',
        rendering:'水彩',palette:'浅蓝',lighting:'明亮',texture:'纸面',negativePrompt:'文字'});
      Object.assign(book.readingPlan,{startIdx:0,endIdx:book.novel.paragraphs.length,
        styleVersion:1,status:'approved',approvedAt:new Date().toISOString(),paused:false});
    }
    if (i===2 || i===3) book.series={id:duplicate,title:'重复系列',volume:2,cast:[]};
    if (i===4) book.series={id:series,title:'风雪',volume:1,cast:[]};
  });
  const originals=books.map(b=>fs.readFileSync(b.filePath));
  const exe=process.argv[2];
  const app=await _electron.launch({executablePath:exe?path.resolve(exe):require('electron'),args:exe?[]:[root],
    cwd:root,env:{...process.env,INKSCENE_TEST_USER_DATA:dir,APPDATA:dir,LOCALAPPDATA:dir}});
  const p=await app.firstWindow(), errors=[];
  const el=s=>p.locator(s), btn=name=>p.getByRole('button',{name,exact:true});
  const click=name=>btn(name).click(), key=k=>p.keyboard.press(k);
  const mode=el('.mode-picker .series-line select');
  const search=async term=>{await key('Control+k');await el('.quick-search input').fill(term);};
  const next=()=>click('下一步 · 选择模式');
  const saved=path.join(dir,'saved.2VN');
  const values=[randomUUID(),randomUUID()];
  try {
    p.setDefaultTimeout(6000);
    p.on('pageerror',e=>errors.push(e.message));
    p.on('dialog',d=>{errors.push('Unexpected browser dialog: '+d.type());void d.dismiss();});
    await app.evaluate(({dialog,BrowserWindow},{saved,values})=>{
      BrowserWindow.getAllWindows()[0].setContentSize(1280,800);
      dialog.showSaveDialog=async()=>({canceled:false,filePath:saved});
      globalThis.probes=[];
      globalThis.fetch=async(url,init)=>{
        const target=new URL(url);
        const image=target.pathname.endsWith('/models');
        const valid=target.hostname==='127.0.0.1' && (image || target.pathname.endsWith('/chat/completions')) &&
          new Headers(init.headers).get('authorization')==='Bearer '+values[Number(image)];
        globalThis.probes.push(valid ? image?'image':'text' : 'unexpected');
        if(!valid)throw Error('Blocked unexpected provider request');
        return Response.json(image?{data:[]}:{choices:[{message:{content:'{"ok":true}'},finish_reason:'stop'}]});
      };
    },{saved,values});
    const cards=el('.wide-card');
    await expect(cards.first()).toBeVisible();
    for (const view of ['沉浸','网格']) {
      await click(view);
      await expect(el(view==='沉浸'?'.mode-stage':'.mode-grid')).toBeVisible();
      await cards.first().focus();
      await expect(cards.first()).toBeFocused();
      await key('ArrowRight');
      await expect(cards.nth(1)).toBeFocused();
      await key('Enter');
      await expect(el('.story-menu h1')).toHaveText('秋天来信');
      await key('Escape');
      await expect(el('.story-menu')).toHaveCount(0);
    }
    await click('沉浸');
    await click('编辑项目《春日港口》');
    await expect(btn('继续自动生成')).toBeVisible();
    await click('设置');
    await expect(el('.book-preferences')).toContainText('当前仅编辑，自动生成已暂停');
    await expect(el('.book-preferences input').last()).toBeChecked();
    await expect(el('label[for="classic-font-size"]')).toContainText('经典阅读器字号');
    await expect(el('#classic-font-size').locator('..')).toContainText('Ren’Py 实时阅读器');
    await p.getByTestId('reader-engine-classic').check();
    await click('保存设置');
    await expect(el('.settings-footer')).toContainText('设置已保存');
    await search('春日港口');
    await key('Enter');
    await expect(el('.story-bar button')).toHaveText('返回设置');
    await expect(el('.story-menu')).toHaveAttribute('aria-busy','false');
    await el('.story-bar button').click();
    await expect(el('.settings-page')).toBeVisible();
    await expect(el('.story-menu')).toHaveCount(0);
    console.log('PASS cover focus, search Enter, return route, editing pause and font settings');

    await click('导入小说');
    const text='第一章　新的故事\n雨后初晴。';
    await el('.title-input').fill('新书草稿');
    await el('.paste-area').fill(text);
    await expect(btn('保存')).toHaveCount(0);
    await expect(btn('另存为')).toHaveCount(0);
    await el('.workspace-services button').last().click();
    const selected=el('.settings-jumps [aria-current]');
    await expect(selected).toHaveText('图片生成');
    await expect(el('#image-platform')).toBeInViewport();
    await el('#image-platform').selectOption('openai-images');
    await el('.workspace-services button').first().click();
    await expect(selected).toHaveText('文本模型');
    const entries=el('.settings-sections > .settings-section');
    for(let i=0;i<2;i++){
      const panel=entries.nth(i);
      await panel.locator('input[type=url]').first().fill('http://127.0.0.1:12345/v1');
      await panel.locator('input[type=text]').first().fill('fixture');
      const field=panel.locator('input[type=password]');
      const clear=field.locator('..').locator('input[type=checkbox]');
      await field.fill(values[i]);
      await clear.check();
      await expect(field).toHaveValue('');
      await field.fill(values[i]);
      await expect(clear).not.toBeChecked();
    }
    await click('导入小说');
    await expect(el('.title-input')).toHaveValue('新书草稿');
    await expect(el('.paste-area')).toHaveValue(text);
    await click('设置');
    await click('保存设置');
    await expect(el('.settings-footer')).toContainText('设置已保存');
    for(const kind of ['text','image']){
      const result=await p.evaluate(key=>window.inkscene.testConnection(key),kind);
      expect(result.ok,result.error).toBe(true);
    }
    expect(await app.evaluate(()=>globalThis.probes)).toEqual(['text','image']);
    for(let i=0;i<2;i++){
      await expect(entries.nth(i).locator('.key-status')).toContainText('已保存');
      const field=entries.nth(i).locator('input[type=password]');
      await field.locator('..').locator('input[type=checkbox]').check();
    }
    await click('保存设置');
    await expect(el('.settings-footer')).toContainText('设置已保存');
    for(let i=0;i<2;i++)await expect(entries.nth(i).locator('.key-status')).toContainText('未保存');
    await click('导入小说');
    await next();
    await expect(mode.locator('option').filter({hasText:'重复系列'})).toBeDisabled();
    await click('取消');
    await expect(el('.paste-area')).toHaveValue(text);
    console.log('PASS import draft, provider navigation, mutually exclusive credentials and mock connections');
    await next();
    await click('仅导入原文，不启用 AI');
    await el('.editor-header').waitFor();
    await click('我的书架');
    await click('收藏当前作品');
    await click('保存');
    await expect(el('.save-toast')).toContainText('新书草稿');
    await expect(el('.cinema-heart')).toHaveAttribute('aria-pressed','true');
    await click('收藏');
    await expect(el('.wide-name')).toHaveText(['新书草稿']);
    await p.reload();
    await expect(cards.first()).toBeVisible();
    await click('收藏');
    await expect(el('.wide-name')).toHaveText(['新书草稿']);
    await click('全部');
    await search('新书草稿');
    await key('Enter');
    await expect(el('.story-menu h1')).toHaveText('新书草稿');
    await key('Escape');
    await expect(el('.story-menu')).toHaveCount(0);
    await expect(el('.wide-name').first()).toBeVisible();
    await el('.collection-open').first().click();
    await el('.wide-card').first().hover();
    await el('.shelf-entry').first().getByRole('button',{name:/管理《/}).click();
    await click('管理系列');
    await el('.volume-list').waitFor();
    await click('添加续集');
    await expect(el('.series-manager [role=alert]')).toContainText('重复副本');
    await key('Escape');
    await expect(el('.series-manager')).toHaveCount(0);
    await key('Escape');
    const group=name=>el('.series-shelf > details').filter({hasText:name});
    const dup=group('重复系列');
    await dup.locator('summary').click();
    await expect(dup.locator('[role=alert]')).toContainText('重复副本');
    await expect(dup.getByText('＋ 添加续集')).toBeDisabled();
    const rejected=await p.evaluate(id=>window.inkscene.seriesSource(id),books[2].id);
    expect(rejected.ok).toBe(false);
    expect(rejected.error).toContain('重复副本');
    const seriesGroup=group('风雪');
    await seriesGroup.locator('summary').click();
    await seriesGroup.getByText('＋ 添加续集').click();
    await expect(el('.paste-area')).toHaveValue('');
    await el('.drop-card input[type=file]').setInputFiles({
      name:'风雪下卷.txt',mimeType:'text/plain',buffer:Buffer.from('续集开篇。')
    });
    await expect(mode).toHaveValue(books[4].id);
    await key('Escape');
    await expect(el('.paste-area')).toHaveValue('续集开篇。');
    await expect(el('.title-input')).toHaveValue('风雪下卷');
    for(const close of ['取消','关闭','Escape']){
      await next();
      await expect(mode).toHaveValue(books[4].id);
      if(close==='Escape')await key('Escape');
      else await click(close);
      await expect(mode).toHaveCount(0);
    }
    await next();
    await expect(mode).toHaveValue(books[4].id);
    await mode.selectOption('');
    await click('取消');
    await next();
    await expect(mode).toHaveValue('');
    await click('取消');
    console.log('PASS first save and reload, duplicate latest volume, sequel return and explicit detachment');

    await click('我的书架');
    await click('编辑项目《秋天来信》');
    await el('.editor-header').waitFor();
    await click('沉浸式阅读');
    const pos=el('.reader-progress input');
    await click('查看原文');
    await key('Escape');
    await expect(el('.reader-log')).toHaveCount(0);
    await click('下一段 →');
    const start=Number(await pos.inputValue());
    await key('ArrowRight');
    await expect(pos).toHaveValue(String(start+1));
    await el('.speed-select').selectOption('1500');
    const play=el('.reader-controls button').nth(1);
    await play.click();
    await search('钟楼');
    await expect(el('.quick-result').first()).toContainText('当前作品 · 跳转章节');
    await p.waitForTimeout(3300);
    await expect(pos).toHaveValue(String(start+1));
    await key('Escape');
    await expect(pos).toHaveValue(String(start+2));
    await click('查看原文');
    await p.waitForTimeout(1750);
    await expect(pos).toHaveValue(String(start+2));
    await key('Escape');
    await click('后台任务');
    await el('.task-drawer').waitFor();
    await p.waitForTimeout(1750);
    await expect(pos).toHaveValue(String(start+2));
    await key('Escape');
    await play.click();
    await search('白夜');
    await key('Enter');
    await expect(pos).toHaveValue('19');
    await expect(el('.reader-text')).toContainText('白夜');
    await expect(el('.story-menu')).toHaveCount(0);
    await p.waitForTimeout(1700);
    await expect(pos).toHaveValue('19');
    for(const [i,b] of books.entries())expect(fs.readFileSync(b.filePath).equals(originals[i])).toBe(true);
    expect(await app.evaluate(()=>globalThis.probes)).toEqual(['text','image']);
    expect(errors).toEqual([]);
    console.log('PASS classic reader keys, modal pause and resume, chapter jump, original files unchanged');
  } finally { await app.close(); }
}
run().catch(e=>{console.error(e);process.exitCode=1;});
