// node docs/ui-concepts/dynamic/verify.cjs [chrome|msedge]
const { chromium }=require('playwright');
const { buildSync }=require('esbuild');
const fs=require('node:fs');
const path=require('node:path');
const assert=require('node:assert/strict');
const {pathToFileURL}=require('node:url');
const root=path.resolve(__dirname,'../../..');
fs.mkdirSync(path.join(root,'.task'),{recursive:true});
const scratch=fs.mkdtempSync(path.join(root,'.task','dynamic-library-'));
const demo=pathToFileURL(path.join(root,'墨境·动态书库 Demo.html')).href;
const bundle=path.join(scratch,'library.inkscene');

async function fixture(){
  // Generate a fresh file with the native project's serializer. Never touch the user's shelf.
  const helpers=path.join(scratch,'fixture.cjs');
  buildSync({absWorkingDir:root,stdin:{contents:`
    export { createProject } from './src/shared/project-utils';
    export { writeProjectBundle } from './src/main/project-bundle';
    export { SceneSchema } from './src/shared/schema';`,resolveDir:root}, platform:'node',format:'cjs',bundle:true,outfile:helpers});
  const {createProject,writeProjectBundle,SceneSchema}=require(helpers);
  const txt='第一章 窗前\n雨天。\n播音室。\n窗边。\n第二章 相遇\n拉琴的人。\n天亮。';
  const project=createProject(txt,'玻璃测试');
  const scene=(idx,page,name,changes={})=>SceneSchema.parse({
    id:'scene-'+idx,type:idx?'illustration':'background',closeup:idx!==0,
    paragraphStartIdx:page,paragraphEndIdx:page+1, promptStatus:'approved',
    image:{meta:{id:'image-'+idx,status:'approved'},camera:{focusX:.74,focusY:.38},
      dataUrl:'data:image/png;base64,'+fs.readFileSync(path.resolve(__dirname,name+'.png')).toString('base64')}, ...changes
  });
  project.scenes=[scene(0,1,'../glass/rain'),scene(1,2,'radio'),scene(2,3,'stag',{promptStatus:'rejected'}),
    scene(3,3,'snow',{imageReplacementReviewRequired:true}),scene(4,5,'violin')];
  project.readingProgress={paragraphIdx:3,timestamp:new Date().toISOString()};
  await writeProjectBundle(bundle,project);
}
async function test(){
  await fixture();
  const original=fs.statSync(bundle);
  const browser=await chromium.launch({channel:process.argv[2]||'chrome',headless:true,
    args:['--disable-gpu-compositing','--disable-direct-composition']});
  try{
    const page=await browser.newPage({viewport:{width:1440,height:900}});
    const errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    page.on('request',req=>{if(/^https?:/.test(req.url())) errors.push('Network: '+req.url())});
    page.setDefaultTimeout(5500);
    const button=name=>page.getByRole('button',{name,exact:true});
    const press=name=>button(name).first().click();
    const scene=async name=>page.waitForFunction(id=>document.querySelector('.scenery .exposure:last-child')?.dataset.scene===id,name);
    const title=()=>page.innerText('.feature h1');
    const covers=page.locator('.rail .cover');
    await page.goto(demo);
    await scene('alley');
    await page.waitForTimeout(1050);
    assert.equal(await covers.count(),6);
    await covers.nth(1).hover();
    await page.waitForTimeout(95);
    await page.mouse.move(1,1);
    await page.waitForTimeout(310);
    assert.equal(await title(),'雨巷初遇');
    await covers.nth(2).hover();await scene('stag');
    assert.equal(await page.locator('.scenery .exposure').count(),2);
    await page.mouse.move(10,10);
    await page.waitForTimeout(1100);
    assert.equal(await title(),'雾隐森林');
    assert.equal(await page.locator('.scenery .exposure').count(),1);
    const transform=()=>page.locator('.scenery .photograph').last().evaluate(el=>getComputedStyle(el).transform);
    const before=await transform();await page.waitForTimeout(280);assert.notEqual(await transform(),before);
    await press('暂停背景动效');await page.waitForTimeout(140);
    const frozen=await transform();await page.waitForTimeout(270);assert.equal(await transform(),frozen);
    await press('开启背景动效');await press('网格');
    await covers.nth(3).hover();await scene('violin');await press('沉浸');
    assert.equal(await title(),'长夜列车');
    await page.keyboard.press('ArrowRight');await scene('scene-4');
    await press('书库预览画面');
    assert.equal(await page.locator('.choice-thumb').count(),1);
    await press('关闭');await press('章节目录');await page.locator('.contents button').nth(1).click();
    await scene('oasis');await press('作品库');await press('书库预览画面');
    assert.equal(await page.locator('.choice-thumb').count(),2);
    await press('场景封面');await scene('scene-4');
    await press('书库预览画面');await press('自动选择最近的特写');await scene('oasis');
    await press('下一部');await scene('snow');
    await press('下一部');await scene('alley');
    await press('下一部');await scene('radio');
    console.log('OK: six scenes, dwell, fade, zoom, pause, manual choice, keyboard, layouts, chapter unlock');
    await press('导入作品');
    await page.locator('.bundle-import input').setInputFiles(bundle);
    await scene('asset-1');
    assert.equal(await title(),'玻璃测试');
    assert.equal(await page.locator('.scenery img').last().evaluate(i=>i.naturalWidth>0),true);
    await press('书库预览画面');
    assert.equal(await page.locator('.choice-thumb').count(),2);
    await press('关闭');await press('继续故事');
    assert.equal(await page.innerText('.prose'),'窗边。');
    await press('下一页');await scene('asset-4');
    await press('回退');await scene('asset-1');
    await press('隐藏');await press('显示阅读面板');
    await press('作品库');assert.equal(fs.statSync(bundle).mtimeMs,original.mtimeMs);
    console.log('OK: native project read-only import, resume, future and rejected images excluded, rewind');
    await press('导入作品');await press('TXT 或粘贴正文');
    await page.locator('textarea').fill('第一章 测试\n晚风。\n水声。');
    await page.locator('input[aria-label="作品名称"]').fill('林间');
    await page.locator('.choices button').nth(2).click();
    await press('加入体验书库');await scene('scene-2');
    await press('收藏《林间》');await press('收藏');assert.equal(await covers.count(),3);
    await press('全部');await page.keyboard.press('Control+k');
    await page.locator('.lookup input').fill('白鹿');assert.equal(await covers.count(),1);await scene('stag');
    await press('关闭搜索');
    await page.emulateMedia({reducedMotion:'reduce'});
    await press('下一部');
    await page.waitForTimeout(550);
    assert.equal(await transform(),'none');
    for (const layout of ['沉浸','网格']) {
      await press(layout);
      for (const [width,height] of [[320,660],[390,844],[740,700],[915,720],[1024,768],[1280,720],[1440,900],[1920,1080]]) {
        await page.setViewportSize({width,height});
        assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),'Overflow at '+width);
      }
    }
    await page.reload();await scene('alley');assert.equal(await covers.count(),6);
    assert.deepEqual(errors,[]);
    console.log('OK: TXT, favorites, search, reduced motion, viewport sweep, reset and offline operation');
  } finally {await browser.close()}
}
test().catch(error=>{console.error(error);process.exitCode=1});

