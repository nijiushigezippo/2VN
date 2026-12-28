const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { buildSync } = require('esbuild');
const { _electron, expect } = require('@playwright/test');
const root = path.resolve(__dirname, '..');
const output = path.join(root, '.task', 'worldbible');
fs.mkdirSync(output, { recursive: true });
const directory = fs.mkdtempSync(path.join(output, 'desktop-'));
const packaged = process.argv[2] && path.resolve(root, process.argv[2]);
const fixtureModule = path.join(directory, 'fixtures.cjs');
buildSync({ stdin: { resolveDir: root, contents: "export { peopleBase, placeBase } from './tests/worldbible/cases';" },
  bundle: true, platform: 'node', format: 'cjs', outfile: fixtureModule });
const cases = require(fixtureModule);
const people = path.join(directory, 'people.inkscene.json');
const places = path.join(directory, 'places.inkscene.json');
const profile = path.join(directory, 'profile');
fs.writeFileSync(people, JSON.stringify(cases.peopleBase()));
fs.writeFileSync(places, JSON.stringify(cases.placeBase()));

const launch = () => _electron.launch({ executablePath: packaged || require('electron'), args: packaged ? [] : [root],
  cwd: root, env: { ...process.env, INKSCENE_TEST_USER_DATA: profile }, timeout: 45000 });

async function open(app, page, file) {
  await app.evaluate(({ dialog }, filename) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [filename] });
  }, file);
  const openToolbar = page.getByRole('button', { name: '打开', exact: true });
  if (await openToolbar.count()) await openToolbar.click();
  else await page.getByRole('button', { name: '打开项目', exact: true }).click();
  const entry = page.getByRole('button', { name: '全书设定库', exact: true });
  await page.getByRole('button', { name: '作品编辑', exact: true }).click();
  await page.getByRole('button',{name:'作品设置', exact:true}).click();
  await page.locator('.project-tools > summary').click();
  await entry.click();
  await expect(page.getByRole('heading', { name: '全书设定库' })).toBeVisible();
  await expect(page.getByRole('heading', { name: '全书证据含后续剧情' })).toBeVisible();
  await expect(page.getByRole('heading', { name: '原文证据' })).toHaveCount(0);
  await page.getByRole('button', { name: '查看含剧透内容' }).click();
}

async function main() {
  let app = await launch();
  try {
    let page = await app.firstWindow();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await expect(page.getByRole('button', { name: '全书设定库', exact: true })).toHaveCount(0);
    await open(app, page, people);
    await page.getByRole('button', { name: '启用并扫描' }).click();
    await expect(page.getByRole('button', { name: '核对本地索引' })).toBeVisible();
    await page.locator('.world-list').getByRole('button', { name: /^黑衣人/ }).click();
    await expect(page.locator('.world-link blockquote')).toContainText('黑衣人本名张三');
    await page.locator('.world-link').getByRole('button', { name: '确认', exact: true }).click();
    await expect(page.locator('.world-link').getByText('已确认', { exact: false }).first()).toBeVisible();
    await page.evaluate(() => document.querySelector('main')?.scrollTo(0, 0));
    await page.screenshot({ path: path.join(directory, 'worldbible-people.png') });
    await page.locator('.world-link').getByRole('button', { name: '撤销关联' }).click();
    await expect(page.locator('.world-link').getByText('已撤销或拒绝', { exact: false }).first()).toBeVisible();
    await page.getByRole('button', { name: '保存', exact: true }).click();
    await expect.poll(() => JSON.parse(fs.readFileSync(people, 'utf8')).worldBible?.changes?.length).toBe(2);

    await app.close();
    app = await launch();
    page = await app.firstWindow();
    page.on('pageerror', error => errors.push(error.message));
    await open(app, page, people);
    await expect(page.getByRole('button', { name: '核对本地索引' })).toBeVisible();
    await expect(page.locator('.world-link').getByText('已撤销或拒绝', { exact: false }).first()).toBeVisible();
    await open(app, page, places);
    await page.getByRole('button', { name: '启用并扫描' }).click();
    await page.getByRole('button', { name: '地点注册表' }).click();
    await page.getByRole('textbox', { name: '搜索' }).fill('桐楼');
    await page.locator('.world-list').getByRole('button', { name: /^桐楼走廊/ }).first().click();
    await expect(page.locator('.world-records').getByText('素材 world-approved-corridor', { exact: false })).toBeVisible();
    await page.evaluate(() => document.querySelector('main')?.scrollTo(0, 0));
    await page.screenshot({ path: path.join(directory, 'worldbible-locations.png') });
    assert.deepEqual(errors, []);
    console.log('全书设定库通过打包版验证。剧透门、本地扫描、确认/撤销、保存重启与地点素材展示。');
    console.log(directory);
  } finally { await app.close(); }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
