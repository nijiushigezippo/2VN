const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const { buildSync } = require('esbuild');

const root = path.resolve(__dirname, '..');
const samples = JSON.parse(fs.readFileSync(path.join(root, 'tests/helpers/pipeline-benchmark.json'), 'utf8'));
const api = new Module(path.join(root, 'pipeline-benchmark-in-memory.cjs'), module);
api.paths = module.paths;
api._compile(buildSync({
  stdin: { resolveDir: root, contents: `
    export { createProject } from './src/shared/project-utils';
    export { TextProviderConfigSchema } from './src/shared/schema';
    export { runLayeredAnalysis } from './src/main/layered-analysis';
    export { measureTextRequests } from './src/main/pipeline-metrics';
    export { compilePresentationSegments } from './src/shared/novel-presentation';
    export { resolvePresentationBackground } from './src/shared/presentation-scene';
    export { resolveVisualPresentation } from './src/shared/visual-shot-resolver';
    export { createRenpyStory } from './src/main/renpy/story';
  ` }, bundle: true, platform: 'node', format: 'cjs', loader: { '.png': 'dataurl' }, write: false
}).outputFiles[0].text, api.id);

function summary(sample, original, project) {
  const a = api.exports;
  const story = a.createRenpyStory(project, 'text');
  const characters = project.characters.map(ch => ch.name);
  const speakers = Object.entries(sample.speakers).map(([id, expected]) => {
    const paragraph = project.novel.paragraphs.find(p => p.id === id);
    const parts = a.compilePresentationSegments(project, paragraph).filter(part => part.type === 'dialogue');
    return { paragraphId: id, matched: parts.some(part => part.speakerName === expected), unknown: !parts.some(p => p.speakerId) };
  });
  const frames = Object.entries(sample.frames).map(([id, expected]) => {
    const actual = new Set([
      ...(project.storyState?.facts ?? []).filter(fact => fact.evidence.paragraphId === id).flatMap(fact => fact.frames),
      ...project.scenes.filter(scene => scene.evidenceRefs.some(ref => ref.paragraphId === id)).map(scene => scene.narrativeFrame)
    ]);
    return { paragraphId: id, matched: expected.filter(frame => actual.has(frame)).length, total: expected.length };
  });
  const physicalAtEnd = a.resolvePresentationBackground(project, project.novel.paragraphs.length - 1).scene?.location ?? null;
  const forbiddenCuts = project.novel.paragraphs.filter((p, i) =>
    sample.nonPhysical.includes(a.resolvePresentationBackground(project, i, p.end).scene?.location)).length;
  const sourceExact = story.fullText === original.novel.fullText && JSON.stringify(story.paragraphs.map(p => p.text)) ===
    JSON.stringify(original.novel.paragraphs.map(p => p.text));
  const degraded = project.novel.paragraphs.filter(p => {
    if (!p.text.trim()) return false;
    const line = project.dialogueLines.find(line => line.paragraphId === p.id);
    return !line || line.presentationDiagnostic?.status === 'degraded';
  }).length;
  const region = sample.expectedRegion;
  const expectedRegionCorrect = region ? project.scenes.some(scene => scene.type === 'background' &&
    scene.narrativeFrame === region.frame && scene.location === region.location &&
    scene.paragraphStartIdx === region.start && scene.paragraphEndIdx === region.end) : null;
  const falseFlashbacks = (sample.presentParagraphs ?? []).filter(i =>
    a.resolveVisualPresentation(project, i, project.novel.paragraphs[i].end).insertFrame === 'flashback').length;
  const locationQuoteRejections = project.storyState?.windows.flatMap(window => window.reports)
    .flatMap(report => report.locationRejections ?? [])
    .filter(item => ['quote_missing', 'quote_ambiguous', 'quote_outside_batch', 'invalid_quote_boundary'].includes(item.code)).length ?? 0;
  return { sourceExact, expectedCharacters: sample.characters.length,
    recognizedCharacters: sample.characters.filter(name => characters.includes(name)).length,
    extraCharacters: characters.filter(name => !sample.characters.includes(name)).length,
    speakers, frames, physicalAtEndCorrect: physicalAtEnd === sample.currentLocation, forbiddenCuts,
    expectedRegionCorrect, falseFlashbacks, locationQuoteRejections, degraded,
    paragraphs: project.novel.paragraphs.length, blankParagraphs: project.novel.paragraphs.filter(p => !p.text.trim()).length,
    shots: project.visualShots?.length ?? 0,
    manualReview: { shotTiming: null, imageTextAlignment: null, portraitConsistency: null, spoilers: null, unjustifiedBlank: null },
    comfyRequests: 0 };
}

async function main() {
  const a = api.exports;
  for (const sample of samples) {
    const p = a.createProject(sample.source, sample.id);
    for (const id of Object.keys({ ...sample.speakers, ...sample.frames })) {
      assert.ok(p.novel.paragraphs.some(para => para.id === id), `Invalid gold range ${sample.id}/${id}`);
    }
    assert.equal(a.createRenpyStory(p, 'text').fullText, sample.source);
    if (sample.expectedBlankParagraphs !== undefined) {
      assert.equal(p.novel.paragraphs.filter(para => !para.text.trim()).length, sample.expectedBlankParagraphs);
    }
  }
  if (process.argv.includes('--check-fixtures')) {
    console.log(JSON.stringify({ mode: 'reference-only', samples: samples.length, sourceExact: true }));
    return;
  }
  const baseUrl = process.env.INKSCENE_BENCH_BASE_URL;
  const model = process.env.INKSCENE_BENCH_MODEL;
  if (!baseUrl || !model) throw new Error('需要设置 INKSCENE_BENCH_BASE_URL 和 INKSCENE_BENCH_MODEL。');
  const key = process.env.INKSCENE_BENCH_API_KEY || '';
  if (!key && !['localhost', '127.0.0.1', '[::1]'].includes(new URL(baseUrl).hostname)) {
    throw new Error('远程模型需要在本机环境中配置 INKSCENE_BENCH_API_KEY。');
  }
  const config = a.TextProviderConfigSchema.parse({ baseUrl, model,
    protocol: process.env.INKSCENE_BENCH_PROTOCOL || 'openai-chat' });
  const repetitions = Number(process.env.INKSCENE_BENCH_REPETITIONS ?? '1');
  assert.ok(Number.isInteger(repetitions) && repetitions >= 1 && repetitions <= 10);
  const visualDrafts = process.argv.includes('--prepare-visual');
  const artifactPrefix = path.join(root, '.task', 'ai-pipeline-benchmark');
  if (visualDrafts) fs.mkdirSync(artifactPrefix, { recursive: true });
  const artifacts = visualDrafts ? fs.mkdtempSync(path.join(artifactPrefix, 'drafts-')) : null;
  for (let repetition = 1; repetition <= repetitions; repetition++) {
    for (const sample of samples) {
      const project = a.createProject(sample.source, sample.id);
      const windowEnd = project.novel.paragraphs.length;
      const timer = performance.now();
      const network = a.measureTextRequests();
      const signal = AbortSignal.timeout(240_000);
      try {
        const result = await a.runLayeredAnalysis(project, 0, windowEnd, config, key, {
          signal, fetchFn: network.fetch, textOnly: !visualDrafts
        });
        const artifact = artifacts && path.join(artifacts, `${sample.id}-${repetition}.inkscene.json`);
        if (artifact) fs.writeFileSync(artifact, JSON.stringify(result));
        console.log(JSON.stringify({ sample: sample.id, repetition, elapsedMs: Math.round(performance.now() - timer),
          usage: network.usage, metrics: summary(sample, project, result), artifact,
          stages: result.storyState?.windows[0]?.reports }));
      } catch {
        console.log(JSON.stringify({ sample: sample.id, repetition, failed: true,
          elapsedMs: Math.round(performance.now() - timer), usage: network.usage }));
      }
    }
  }
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
