// Offline. Create genuine, signed save slots inside a disposable reader instance.
const { _electron, expect } = require('@playwright/test');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const root = path.resolve(__dirname, '..');
const profile = fs.mkdtempSync(path.join(root, '.task/story-test-'));
const fixture = path.join(profile, 'fixture.cjs');
require('esbuild').buildSync({ entryPoints:[path.join(root,'src/shared/project-utils.ts')], outfile:fixture, platform:'node', bundle:true });
const {createProject} = require(fixture);
const read = f => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
const runtime = path.join(profile, 'runtime-reader');
const wait = f => expect.poll(f,{timeout:35000,intervals:[200,500]}).toBe(true);
const exe = process.argv[2];
async function main() {
  console.log(profile);
  const app = await _electron.launch({executablePath:exe ? path.resolve(exe) : require('electron'),
    args:exe ? [] : [root], cwd:root, env:{...process.env, INKSCENE_TEST_USER_DATA:profile, APPDATA:profile, LOCALAPPDATA:profile}});
  const page = await app.firstWindow();
  const errors = [];
  page.on('pageerror',e=>errors.push(e.message));
  page.on('dialog',d=>d.accept().catch(()=>{}));
  page.on('console',m=>{if(m.type()==='error') console.log(m.text().slice(0,600));});
  const call = async (name,...args) => {
    const result = await page.evaluate(([key,...args])=>window.inkscene[key](...args),[name,...args]);
    assert.ok(result.ok, result.error);
    return result.data;
  };
  const snap = name => page.screenshot({path:path.join(profile,name+'.png')});
  const menu = page.locator('dialog.story-menu[open]');
  const home = page.locator('.cinema-cta .wide-play');
  const suggested = menu.locator('.story-options button.suggested');
  const palette = button => button.evaluate(el => {
    const {backgroundImage, backgroundColor, color} = getComputedStyle(el);
    return {backgroundImage, backgroundColor, color};
  });
  const enter = async () => {
    await home.click({timeout:7000});
    await expect(menu).toBeVisible();
  };
  let dir, lastSession;
  const beat = async ordinal => {
    let state;
    await wait(()=>{
      const m = read(path.join(runtime,'last-reader.json'));
      if (!m) return false;
      dir = path.join(runtime,m.projectKey,m.scriptVersion+'-'+m.source);
      state = read(path.join(dir,'inkscene-reader-heartbeat.json'));
      // A heartbeat also exists while the window is hidden. Only stop a
      // session after its visible page has produced a durable bookmark.
      const checkpoint = read(path.join(dir,'inkscene-reader-checkpoint.json'));
      return !!state?.sessionId && state.sessionId !== lastSession &&
        checkpoint?.sessionId === state.sessionId && checkpoint.ordinal === state.ordinal;
    });
    lastSession=state.sessionId;
    assert.equal(state.ordinal,ordinal);
    console.log('PASS ordinal',state.ordinal,'furthest',state.furthestOrdinal);
    return state;
  };
  const back = async () => {
    console.log('Leaving');
    await page.evaluate(()=>window.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape'})));
    await expect(page.locator('.story-stage')).toHaveCount(0,{timeout:10000});
    await page.waitForSelector('.in-library',{timeout:10000});
  };
  try {
    const file = path.join(profile, 'story.inkscene');
    const p = createProject('第一章 归途\n细雨落在窗上。\n风穿过站台。\n远方，一点灯火亮了起来。\n第二章 重逢\n列车缓缓停下。','雾中的列车');
    p.readingMode = 'text';
    await app.evaluate(({dialog},file)=>{dialog.showSaveDialog=async()=>({canceled:false,filePath:file});},file);
    await call('saveProject',p,true);
    const item = (await call('listRecentProjects'))[0];
    const book = (await call('openRecentProject',item.id)).project;
    const unchanged = fs.readFileSync(file);
    await page.reload();
    await expect(home).toBeVisible();
    await page.mouse.move(4,150);
    await page.keyboard.press('Tab');
    await home.focus();
    await expect(home).toHaveCSS('outline-style','solid');
    const focusColor = await home.evaluate(el => getComputedStyle(el).outlineColor);
    const normal = await palette(home);
    assert.match(normal.backgroundImage,/linear-gradient/);
    await home.hover();
    await expect(home).toHaveCSS('background-color','rgb(255, 255, 255)');
    const hover = await palette(home);
    await enter();
    await expect(suggested).toContainText('从头开始');
    await expect.poll(()=>palette(suggested)).toEqual(normal);
    await page.keyboard.press('Tab');
    await suggested.focus();
    await expect(suggested).toHaveCSS('outline-style','solid');
    await expect(suggested).toHaveCSS('outline-color',focusColor);
    await suggested.hover();
    await expect.poll(()=>palette(suggested)).toEqual(hover);
    await page.mouse.move(4,150);
    console.log('PASS primary palette, keyboard focus and hover',normal);
    await expect(menu.getByText('暂无存档')).toBeVisible();
    await expect(menu.locator('.story-options button').nth(1)).toBeDisabled();
    await page.keyboard.press('Escape');
    await expect(menu).toHaveCount(0);
    assert.ok(!fs.existsSync(path.join(runtime,'last-reader.json')));
    book.readingProgress = {paragraphIdx:3,liveSourceStart:book.novel.paragraphs[3].start,timestamp:new Date().toISOString()};
    const session = await call('liveReaderStart',book,true,true);
    await beat(3);
    await call('liveReaderStop',session.sessionId);
    assert.ok(dir.startsWith(profile+path.sep));
    // The test hook never ships with the reader and is scoped to this temporary book.
    fs.writeFileSync(path.join(dir,'game','test_slots.rpy'),String.raw `
init python in ink_test:
    import os
    _constant = True
    legacy = os.path.exists(os.path.join(renpy.config.basedir, "legacy-test")) and not os.path.exists(os.path.join(renpy.config.basedir, "legacy-ready"))
    def save_once():
        marker = os.path.join(renpy.config.basedir, "legacy-ready" if legacy else "slots-ready")
        if os.path.exists(marker):
            return
        renpy.take_screenshot()
        for slot in (("2-1",) if legacy else ("1-1", "quick-1", "auto-1")):
            renpy.save(slot)
        with open(marker,"w") as f:
            f.write("ok")

init 999 python:
    config.overlay_screens.append("ink_test_save")
    if ink_test.legacy:
        config.label_callbacks.remove(inkscene_live.bookmark_boundary)
        config.save_json_callbacks.remove(inkscene_live.slot_metadata)

screen ink_test_save():
    if getattr(renpy.store, "inkscene_position", -1) == 3:
        timer 1.0 action Function(ink_test.save_once)
`);
    await enter();
    await expect(menu.getByText(/上次读到第 4 段/)).toBeVisible();
    await expect(suggested).toContainText('继续阅读');
    await expect.poll(()=>palette(suggested)).toEqual(normal);
    await page.waitForTimeout(900);
    await snap('menu');
    await menu.locator('button.suggested').click();
    await beat(3);
    await wait(()=>fs.existsSync(path.join(dir,'slots-ready')));
    await back();
    await enter();
    const slots = menu.getByRole('button',{name:/读取存档/});
    await expect(slots).toBeEnabled();
    console.log('Showing slots');
    await slots.click();
    await expect(menu.locator('.slot-card:enabled')).toHaveCount(3);
    await expect(menu.locator('.slot-card img')).toHaveCount(3);
    await expect.poll(()=>palette(menu.locator('.slot-tools [aria-pressed=true]'))).toEqual(normal);
    await page.waitForTimeout(550);
    await snap('slots');
    for (const name of ['自动','快速','手动']) {
      await menu.getByRole('button',{name,exact:true}).click();
      await expect(menu.locator('.slot-card:enabled')).toHaveCount(1);
    }
    await page.keyboard.press('Escape');
    await expect(menu.locator('button.suggested')).toContainText('继续阅读');
    for (const label of [/手动存档 1-1/, /快速存档 1/, /自动存档 1/]) {
      await menu.getByRole('button',{name:/从头开始/}).click();
      const again = await beat(0);
      assert.equal(again.furthestOrdinal,3);
      await back();
      await page.reload();
      await enter();
      await slots.click();
      await menu.getByRole('button',{name:label}).click();
      await beat(3);
      await page.waitForSelector('.story-stage.mounted',{timeout:15000});
      await back();
      await enter();
      await expect(menu.getByText(/上次读到第 4 段/)).toBeVisible();
      console.log('PASS exact native load',label.toString());
    }
    // Emulate a live-v6 save created before the entry checkpoint and metadata existed.
    fs.writeFileSync(path.join(dir, 'legacy-test'), '1');
    await menu.locator('button.suggested').click();
    await beat(3);
    await wait(()=>fs.existsSync(path.join(dir,'legacy-ready')));
    await back();
    await enter();
    await menu.getByRole('button',{name:/从头开始/}).click();
    await beat(0);
    await back();
    await enter();
    await slots.click();
    await menu.getByRole('button',{name:/手动存档 2-1/}).click();
    await beat(3);
    await back();
    console.log('PASS pre-menu live-v6 slot');
    assert.deepEqual(fs.readFileSync(file),unchanged);
    assert.deepEqual(errors,[]);
    console.log('PASS story menu, cancel, native slots, rewind and load, original file intact');
  } catch(e) {
    console.log(String(e));
    await snap('failure').catch(()=>{});
    console.error(errors, (await page.locator('body').innerText().catch(()=>'')).slice(0,500));
    throw e;
  } finally { await app.close(); }
}
main().catch(e=>{console.error(e);process.exitCode=1;});
