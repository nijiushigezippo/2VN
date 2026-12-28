const fs = require('node:fs/promises');
const path = require('node:path');
const Module = require('node:module');
const { buildSync } = require('esbuild');

const root = path.resolve(__dirname, '..');
const moduleFile = path.join(root, 'quality-evaluation-in-memory.cjs');
const runtime = new Module(moduleFile);
runtime.paths = module.paths;
runtime._compile(buildSync({
  stdin: { resolveDir: root, contents: "export * from './tests/evaluation/runners/run';" },
  bundle: true, platform: 'node', format: 'cjs', write: false, loader: { '.png': 'dataurl' }
}).outputFiles[0].text, moduleFile);
const api = runtime.exports;
const cassette = path.join(root, 'tests/evaluation/recordings/night-shift.json');
const baseline = path.join(root, 'tests/evaluation/reports/baseline-v0.3.0.json');
const privateDirectory = path.join(root, '.task', 'quality');
const json = async file => JSON.parse(await fs.readFile(file, 'utf8'));
const write = async (file, data) => {
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, JSON.stringify(data, null, 2) + '\n', 'utf8');
};

async function projectFile(file) {
  if (!file) throw new Error('请提供项目快照路径。');
  return api.validateProjectImport(await api.isProjectBundle(file) ? await api.readProjectBundle(file) : await json(file));
}

function measure(report) {
  console.log(JSON.stringify({ id: report.id, samples: report.samples.length,
    metrics: Object.fromEntries(Object.entries(report.metrics).map(([key, metric]) => [key, metric.value])),
    issues: report.samples.flatMap(s => s.issues).reduce((map, item) => ({ ...map, [item.code]: (map[item.code] ?? 0) + 1 }), {}) }, null, 2));
  if (report.samples.some(sample => sample.metrics.sourceExact?.value !== 1)) process.exitCode = 1;
}

async function main() {
  const [command, projectPath, goldPath, fourth] = process.argv.slice(2);
  if (command === '--refresh-fixture-recording') {
    const { recording } = await api.makeSyntheticRecording();
    await write(cassette, recording);
    console.log(`录制 ${recording.exchanges.length} 条人工模拟响应。`);
    return;
  }
  if (!command || command === '--save-baseline') {
    const report = await api.runCorpus(await json(cassette));
    if (command === '--save-baseline' && report.appVersion !== '0.3.0') {
      throw new Error('V0.3.0 发布基线已经归档。请直接运行 npm run test:quality 将当前结果保存为新报告。');
    }
    // Default runs preserve history. The checked-in baseline is only overwritten explicitly.
    const file = command === '--save-baseline' ? baseline : path.join(privateDirectory, report.id + '.json');
    await write(file, report);
    measure(report);
    console.log(file);
    return;
  }
  if (!['--snapshot', '--snapshot-world', '--record-live', '--replay'].includes(command) || !goldPath) {
    throw new Error('用法见 docs/quality-evaluation-system.md。');
  }
  const initial = await projectFile(projectPath);
  const annotations = await json(goldPath);
  const gold = api.GoldCaseSchema.parse({ ...annotations, source: annotations.source ?? initial.novel.fullText });
  const analysisWindow = command === '--record-live' && fourth ? fourth.split(':').map(Number) : null;
  const range = (command === '--snapshot' || command === '--snapshot-world') && fourth ? fourth.split(':').map(Number) : undefined;
  let working = initial, stages, recording;
  if (command === '--snapshot-world') {
    const [start, end] = range ?? [0, initial.novel.paragraphs.length];
    working = api.confirmWorldWindow({ ...initial, worldBible: api.bootstrapWorldBible(initial) }, start, end);
  }
  if (command === '--record-live') {
    const budget = Number(process.env.INKSCENE_QUALITY_MAX_REQUESTS);
    const baseUrl = process.env.INKSCENE_QUALITY_BASE_URL;
    const model = process.env.INKSCENE_QUALITY_MODEL;
    if (!baseUrl || !model || !Number.isInteger(budget) || budget < 1 || budget > 1000) {
      throw new Error('真实录制须显式配置 INKSCENE_QUALITY_BASE_URL、INKSCENE_QUALITY_MODEL 和 INKSCENE_QUALITY_MAX_REQUESTS。');
    }
    const config = api.TextProviderConfigSchema.parse({ baseUrl, model, protocol: process.env.INKSCENE_QUALITY_PROTOCOL || 'openai-chat' });
    const result = await api.recordQualityAnalysis(initial, config,
      process.env.INKSCENE_QUALITY_API_KEY || '', [analysisWindow ?? [0, initial.novel.paragraphs.length]],
      fetch, budget, 'developer-live');
    working = result.project;
    stages = result.stages;
    recording = result.recording;
  } else if (command === '--replay') {
    const result = await api.replayQualityAnalysis(initial, await json(fourth));
    working = result.project;
    stages = result.stages;
    recording = result.recording;
  }
  const sample = await api.evaluateProject(working, gold, { range, stages, mode: command === '--replay' ? 'offline-replay'
    : command === '--record-live' ? 'live-model-recording' : 'saved-snapshot', observations: annotations.observations,
  portraitReviews: annotations.portraitReviews });
  const report = api.makeQualityReport(gold.title, [gold], [sample], { range, cassette: recording?.config,
    source: recording?.initialFingerprint, windows: recording?.windows, command,
    exchanges: recording?.exchanges.map(({ requestKey, status, body, error }) => [requestKey, status, body, error]) }, true,
  ['保留在本地。正文、模型响应和图像观察可能涉及私人项目。', '画面以实际生成的 Ren’Py 指令核对，原生像素由独立观察提供。']);
  const file = path.join(privateDirectory, report.id + '.private.json');
  await write(file, command === '--record-live'
    ? api.qualityRedactor([process.env.INKSCENE_QUALITY_API_KEY || '']).redact(report) : report);
  if (command === '--record-live') await write(path.join(privateDirectory, report.id + '.recording.private.json'), recording);
  measure(report);
  console.log(file);
}

main().catch(error => { console.error(error.message); process.exitCode = 1; });
