const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const http = require('node:http');
const path = require('node:path');
const { _electron } = require('@playwright/test');
const esbuild = require('esbuild');

const root = path.resolve(__dirname, '..');
const broken = new Set(['p-7', 'p-8', 'p-9']);

async function main() {
  const [exe, mode] = process.argv.slice(2);
  const base = path.join(root, '.task', 'dialogue-v025');
  await fs.mkdir(base, { recursive: true });
  const workspace = await fs.mkdtemp(path.join(base, 'preparation-'));
  const moduleFile = path.join(workspace, 'fixture.cjs');
  esbuild.buildSync({ stdin: { resolveDir: root, contents: `
    export { createProject } from './src/shared/project-utils';
    export { approvedStyle } from './tests/helpers/visual-fixture';
  ` }, bundle: true, platform: 'node', format: 'cjs', outfile: moduleFile });
  const { createProject, approvedStyle } = require(moduleFile);
  const text = Array.from({ length: 50 }, (_, index) => `第 ${index + 1} 段。蜡烛🕯晃了一下。门外又响了一声。`).join('\r\n\r\n');
  const project = approvedStyle(createProject(text, '段尾回归'));
  const dialogueLines = project.novel.paragraphs.map(paragraph => ({
    paragraphId: paragraph.id, speakerId: null, speakerName: null, emotion: null, isNarration: true,
    segments: [{ type: 'narration', start: 0, end: paragraph.text.length - (broken.has(paragraph.id) ? 8 : 0) }]
  }));
  const reply = { characters: [], scenes: [], dialogueLines, sceneDisposition: 'unknown' };
  let requests = 0;
  let manualRetry = false;
  const server = http.createServer(async (request, response) => {
    for await (const _ of request) { /* Drain the local synthetic prompt. */ }
    requests++;
    assert.equal(request.url, '/v1/chat/completions');
    response.setHeader('content-type', 'application/json');
    const target = project.novel.paragraphs[7];
    const payload = manualRetry ? { ...reply, dialogueLines: [{ ...dialogueLines[7], segments: [
      { type: 'narration', start: 0, end: target.text.length }
    ] }] } : reply;
    response.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(payload) }, finish_reason: 'stop' }] }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  let app;
  try {
    const executablePath = path.resolve(root, exe ?? 'release/dialogue-anchors/win-unpacked/2VN.exe');
    app = await _electron.launch({ executablePath, cwd: root, env: {
      ...process.env, INKSCENE_TEST_USER_DATA: path.join(workspace, 'profile')
    } });
    const version = await app.evaluate(({ app }) => app.getVersion());
    const page = await app.firstWindow();
    const endpoint = `http://127.0.0.1:${server.address().port}/v1`;
    const configured = await page.evaluate(async baseUrl => {
      const current = await window.inkscene.getSettings();
      return window.inkscene.saveSettings({ ...current.data.settings, saveApiKeys: false,
        textProvider: { ...current.data.settings.textProvider, protocol: 'openai-chat', baseUrl, model: 'fixture',
          jsonMode: 'none', timeoutMs: 10000 } }, { text: 'fixture-key' });
    }, endpoint);
    assert.equal(configured.ok, true, configured.error);

    const prepare = snapshot => page.evaluate(value => window.inkscene.prepareReading(value, 0, 50), snapshot);
    const result = await prepare(project);
    if (mode === 'baseline') {
      assert.equal(result.ok, false);
      assert.match(result.error, /p-7.*p-8.*p-9/);
      assert.match(result.error, /片段没有覆盖段尾原文/);
      assert.equal(requests, 2);
      console.log(JSON.stringify({ version, paragraphs: 50, failedParagraphs: [...broken], calls: requests, success: result.ok }));
      return;
    }

    assert.equal(result.ok, true, result.error);
    const prepared = result.data.project;
    assert.equal(prepared.novel.fullText, project.novel.fullText);
    assert.equal(prepared.dialogueLines.length, 50);
    for (const [index, line] of prepared.dialogueLines.entries()) {
      const source = project.novel.paragraphs[index];
      assert.equal(line.paragraphId, source.id);
      assert.equal(line.segments.map(segment => source.text.slice(segment.start, segment.end)).join(''), source.text);
      assert.equal(line.segments.at(-1).end, source.text.length);
      assert.equal(Boolean(line.presentationDiagnostic), broken.has(line.paragraphId));
      if (!broken.has(line.paragraphId)) assert.equal(line.segments.length, 1);
    }
    assert.equal(requests, 1);
    const reused = await prepare(prepared);
    assert.equal(reused.ok, true, reused.error);
    assert.equal(requests, 1);

    const fixture = path.join(workspace, 'diagnostics.inkscene.json');
    await fs.writeFile(fixture, JSON.stringify(prepared));
    await page.reload();
    await page.waitForFunction(() => Boolean(window.inkscene));
    await app.evaluate(({ dialog }, file) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] });
    }, fixture);
    await page.getByRole('button', { name: '打开', exact: true }).click();
    await page.getByText('对白标注诊断（3 段）', { exact: true }).click();
    const p7 = page.locator('li').filter({ hasText: 'p-7' });
    manualRetry = true;
    await p7.getByRole('button', { name: '重新分析本段' }).click();
    await page.getByText('对白标注诊断（2 段）', { exact: true }).waitFor();
    assert.equal(requests, 2);
    console.log(JSON.stringify({ version, paragraphs: 50, repairedParagraphs: [...broken], calls: 1,
      repeatedPreparationCalls: 0, manualRetryCalls: 1, success: result.ok, lossless: true }));
  } finally {
    await app?.close().catch(() => {});
    await new Promise(resolve => server.close(resolve));
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
