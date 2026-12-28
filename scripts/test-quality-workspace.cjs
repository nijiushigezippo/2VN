const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { _electron, expect } = require('@playwright/test');

const root = path.resolve(__dirname, '..');
const directory = fs.mkdtempSync(path.join(root, '.task', 'quality-desktop-'));
const packageFile = process.argv[2] && path.resolve(root, process.argv[2]);
const comparablePath = path.join(directory, 'comparable-report.json');
const baselinePath = path.join(root, 'tests/evaluation/reports/baseline-v0.3.0.json');
const baseline = JSON.parse(fs.readFileSync(baselinePath, 'utf8'));
const comparable = { ...baseline, title: '可比的当前报告', appVersion: '0.3.1' };
fs.writeFileSync(comparablePath, JSON.stringify(comparable));

async function main() {
  const electron = await _electron.launch({
    executablePath: packageFile || require('electron'), args: packageFile ? [] : [root], cwd: root,
    env: { ...process.env, INKSCENE_TEST_USER_DATA: path.join(directory, 'profile') }, timeout: 45000
  });
  try {
    const page = await electron.firstWindow();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.waitForLoadState('domcontentloaded');
    const title = page.getByRole('heading', { name: '生成质量评测' });
    const entry = page.getByRole('button', { name: '生成质量评测' });
    await expect(entry).toHaveCount(0);
    await page.getByRole('button', { name: '设置', exact: true }).click();
    await page.locator('.developer-tools > summary').click();
    await entry.click();
    await expect(title).toBeVisible();
    await expect(page.getByText('5 个样本', { exact: false }).first()).toBeVisible();
    await expect(page.getByRole('heading', { name: '逐段画面诊断' })).toBeVisible();
    await expect(page.getByText('原生 Ren’Py 画面未观察')).toBeVisible();
    await expect(page.getByRole('button', { name: '评估当前项目（离线）' })).toBeDisabled();
    const invalid = await page.evaluate(() => window.inkscene.readQualityReport('../outside'));
    assert.equal(invalid.ok, false);

    await electron.evaluate(({ dialog }, filename) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [filename] });
    }, comparablePath);
    await page.getByRole('button', { name: '导入报告' }).click();
    await expect(page.getByLabel('当前报告')).toHaveValue(/^[0-9a-f-]{36}$/);
    await page.getByLabel('对比基准').selectOption(baseline.id);
    await expect(page.getByText('版本对比与完整指标')).toBeVisible();
    await expect(page.getByText('0.0 个百分点', { exact: true }).first()).toBeVisible();
    await page.getByText('立绘人工复核（1 组）', { exact: true }).click();
    await page.getByLabel('五官与脸型').selectOption('mismatch');
    await page.getByLabel('审核人').fill('桌面测试');
    await page.getByLabel('证据与说明').fill('回归验证新报告和旧报告独立保存。');
    await page.getByRole('button', { name: '保存为新报告' }).click();
    await expect(page.getByLabel('当前报告').locator('option', { hasText: '立绘复核' })).toHaveCount(1);
    const review = await page.evaluate(async () => {
      const list = await window.inkscene.listQualityReports();
      if (!list.ok) return null;
      const history = await window.inkscene.readQualityReport(list.data[0].id);
      return history.ok ? history.data : null;
    });
    assert.equal(review.samples[0].portraitReviews.length, 1);
    assert.ok(review.samples[0].issues.some(issue => issue.code === 'CHARACTER_DRIFT'));
    await page.screenshot({ path: path.join(directory, 'quality-workspace.png') });

    await page.getByRole('button', { name: '我的书架' }).click();
    await page.getByRole('button', { name: '体验演示项目' }).click();
    await page.getByRole('button', { name: '设置', exact: true }).click();
    await page.locator('.developer-tools > summary').click();
    await entry.click();
    await page.getByRole('button', { name: '评估当前项目（离线）' }).click();
    await expect(page.getByText('私人报告', { exact: false })).toBeVisible();
    await expect(page.getByRole('heading', { name: '逐段画面诊断' })).toBeVisible();
    await page.getByLabel('对比基准').selectOption(baseline.id);
    await expect(page.getByRole('status')).toHaveText(/无法直接比较/);
    assert.deepEqual(errors, []);
    console.log('质量工作区验证通过。开发者工具入口、离线快照、报告导入、版本对比、立绘复核及本地历史。');
    console.log(directory);
  } finally { await electron.close(); }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
